#![cfg(test)]
extern crate std;
use std::format;

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, vec};

struct Setup {
    env: Env,
    client: OrbitEscrowClient<'static>,
    token: Address,
    payer: Address,
    alice: Address,
    bob: Address,
    arbiter: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(OrbitEscrow, ());
    let client = OrbitEscrowClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let payer = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token).mint(&payer, &10_000);

    Setup {
        alice: Address::generate(&env),
        bob: Address::generate(&env),
        arbiter: Address::generate(&env),
        env,
        client,
        token,
        payer,
    }
}

fn balance(env: &Env, token: &Address, who: &Address) -> i128 {
    token::Client::new(env, token).balance(who)
}

#[test]
fn happy_path_split_release() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 86_400;
    let id = s.client.create(
        &s.payer,
        &s.token,
        &vec![
            &s.env,
            Payee { address: s.alice.clone(), share_bps: 7_000 },
            Payee { address: s.bob.clone(), share_bps: 3_000 },
        ],
        &None,
        &deadline,
    );
    assert_eq!(id, 0);
    assert_eq!(s.client.count(), 1);

    s.client.fund(&id, &1_001); // odd amount exercises rounding remainder
    assert_eq!(balance(&s.env, &s.token, &s.payer), 8_999);
    assert_eq!(s.client.get(&id).status, Status::Funded);

    s.client.release(&id, &s.payer);
    assert_eq!(balance(&s.env, &s.token, &s.alice), 700);
    assert_eq!(balance(&s.env, &s.token, &s.bob), 301); // remainder to last payee
    assert_eq!(s.client.get(&id).status, Status::Released);
}

#[test]
fn arbiter_can_release_stranger_cannot() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 86_400;
    let id = s.client.create(
        &s.payer,
        &s.token,
        &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }],
        &Some(s.arbiter.clone()),
        &deadline,
    );
    s.client.fund(&id, &500);

    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_release(&id, &stranger),
        Err(Ok(Error::NotAuthorized))
    );

    s.client.release(&id, &s.arbiter);
    assert_eq!(balance(&s.env, &s.token, &s.alice), 500);
}

#[test]
fn refund_after_deadline_only() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 3_600;
    let id = s.client.create(
        &s.payer,
        &s.token,
        &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }],
        &None,
        &deadline,
    );
    s.client.fund(&id, &800);

    assert_eq!(
        s.client.try_refund(&id),
        Err(Ok(Error::DeadlineNotReached))
    );

    s.env.ledger().set_timestamp(deadline + 1);
    s.client.refund(&id);
    assert_eq!(balance(&s.env, &s.token, &s.payer), 10_000);
    assert_eq!(s.client.get(&id).status, Status::Refunded);
}

#[test]
fn validation_and_state_errors() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 86_400;

    // Shares must sum to 10_000.
    assert_eq!(
        s.client.try_create(
            &s.payer,
            &s.token,
            &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 9_999 }],
            &None,
            &deadline,
        ),
        Err(Ok(Error::InvalidShares))
    );

    // Deadline must be in the future.
    assert_eq!(
        s.client.try_create(
            &s.payer,
            &s.token,
            &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }],
            &None,
            &s.env.ledger().timestamp(),
        ),
        Err(Ok(Error::InvalidDeadline))
    );

    let id = s.client.create(
        &s.payer,
        &s.token,
        &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }],
        &None,
        &deadline,
    );

    // Cannot release before funding; cannot fund twice; cancel only pre-funding.
    assert_eq!(
        s.client.try_release(&id, &s.payer),
        Err(Ok(Error::WrongStatus))
    );
    s.client.fund(&id, &100);
    assert_eq!(s.client.try_fund(&id, &100), Err(Ok(Error::AlreadyFunded)));
    assert_eq!(s.client.try_cancel(&id), Err(Ok(Error::WrongStatus)));

    assert_eq!(s.client.try_get(&999), Err(Ok(Error::NotFound)));
}

#[test]
fn cancel_unfunded() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 86_400;
    let id = s.client.create(
        &s.payer,
        &s.token,
        &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }],
        &None,
        &deadline,
    );
    s.client.cancel(&id);
    assert_eq!(s.client.get(&id).status, Status::Cancelled);
}

// ---------- v2: milestones, delivery proofs, arbiter refund ----------

use soroban_sdk::testutils::{Events as _, MockAuth, MockAuthInvoke};
use soroban_sdk::IntoVal;
use soroban_sdk::BytesN;

fn milestone_escrow(s: &Setup, arbiter: Option<Address>, milestones: &[i128]) -> u64 {
    let deadline = s.env.ledger().timestamp() + 86_400;
    let mut ms = Vec::new(&s.env);
    for m in milestones {
        ms.push_back(*m);
    }
    s.client.create_milestones(
        &s.payer,
        &s.token,
        &vec![
            &s.env,
            Payee { address: s.alice.clone(), share_bps: 7_000 },
            Payee { address: s.bob.clone(), share_bps: 3_000 },
        ],
        &arbiter,
        &deadline,
        &ms,
    )
}

#[test]
fn milestones_release_in_order_with_split() {
    let s = setup();
    let id = milestone_escrow(&s, None, &[400, 601]);
    // must fund exactly the milestone sum
    assert_eq!(s.client.try_fund(&id, &1_000), Err(Ok(Error::InvalidAmount)));
    s.client.fund(&id, &1_001);

    assert_eq!(s.client.release_milestone(&id, &s.payer), 0);
    assert_eq!(balance(&s.env, &s.token, &s.alice), 280);
    assert_eq!(balance(&s.env, &s.token, &s.bob), 120);
    let e = s.client.get(&id);
    assert_eq!(e.status, Status::Funded);
    assert_eq!(e.released_count, 1);
    assert_eq!(e.released_amount, 400);

    assert_eq!(s.client.release_milestone(&id, &s.payer), 1);
    assert_eq!(balance(&s.env, &s.token, &s.alice), 280 + 420);
    assert_eq!(balance(&s.env, &s.token, &s.bob), 120 + 181); // remainder to last payee
    let e = s.client.get(&id);
    assert_eq!(e.status, Status::Released);
    assert_eq!(e.released_amount, 1_001);
    assert_eq!(balance(&s.env, &s.token, &s.client.address), 0);

    assert_eq!(
        s.client.try_release_milestone(&id, &s.payer),
        Err(Ok(Error::WrongStatus))
    );
}

#[test]
fn milestone_validation() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 86_400;
    let payees = vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }];
    let bad: [&[i128]; 3] = [&[], &[100, 0], &[1; 11]];
    for ms in bad {
        let mut v = Vec::new(&s.env);
        for m in ms {
            v.push_back(*m);
        }
        assert_eq!(
            s.client
                .try_create_milestones(&s.payer, &s.token, &payees, &None, &deadline, &v),
            Err(Ok(Error::InvalidMilestones))
        );
    }
    let overflow = vec![&s.env, i128::MAX, 1];
    assert_eq!(
        s.client
            .try_create_milestones(&s.payer, &s.token, &payees, &None, &deadline, &overflow),
        Err(Ok(Error::InvalidMilestones))
    );
}

#[test]
fn v1_create_is_single_milestone_and_release_pays_rest() {
    let s = setup();
    let deadline = s.env.ledger().timestamp() + 86_400;
    let id = s.client.create(
        &s.payer,
        &s.token,
        &vec![&s.env, Payee { address: s.alice.clone(), share_bps: 10_000 }],
        &None,
        &deadline,
    );
    s.client.fund(&id, &500);
    assert_eq!(s.client.get(&id).milestones, vec![&s.env, 500_i128]);

    // release() after a partial milestone release pays only what is left
    let id2 = milestone_escrow(&s, None, &[100, 200, 300]);
    s.client.fund(&id2, &600);
    s.client.release_milestone(&id2, &s.payer);
    s.client.release(&id2, &s.payer);
    let e = s.client.get(&id2);
    assert_eq!(e.status, Status::Released);
    assert_eq!(e.released_count, 3);
    assert_eq!(balance(&s.env, &s.token, &s.alice), 420); // 70% of 600
    assert_eq!(balance(&s.env, &s.token, &s.bob), 180);
}

#[test]
fn refund_after_partial_release_returns_only_remainder() {
    let s = setup();
    let id = milestone_escrow(&s, None, &[300, 700]);
    s.client.fund(&id, &1_000);
    s.client.release_milestone(&id, &s.payer);
    assert_eq!(s.client.try_refund(&id), Err(Ok(Error::DeadlineNotReached)));
    s.env.ledger().with_mut(|l| l.timestamp += 86_401);
    assert_eq!(s.client.refund(&id), 700);
    assert_eq!(balance(&s.env, &s.token, &s.payer), 10_000 - 300);
    assert_eq!(s.client.get(&id).status, Status::Refunded);
}

#[test]
fn arbiter_can_release_milestone_and_refund_before_deadline() {
    let s = setup();
    let id = milestone_escrow(&s, Some(s.arbiter.clone()), &[500, 500]);
    s.client.fund(&id, &1_000);
    s.client.release_milestone(&id, &s.arbiter);

    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_arbiter_refund(&id, &stranger),
        Err(Ok(Error::NotAuthorized))
    );
    assert_eq!(
        s.client.try_arbiter_refund(&id, &s.payer),
        Err(Ok(Error::NotAuthorized))
    );
    assert_eq!(s.client.arbiter_refund(&id, &s.arbiter), 500);
    assert_eq!(balance(&s.env, &s.token, &s.payer), 10_000 - 500);
    assert_eq!(s.client.get(&id).status, Status::Refunded);

    // no arbiter configured -> nobody can arbiter_refund
    let id2 = milestone_escrow(&s, None, &[100]);
    s.client.fund(&id2, &100);
    assert_eq!(
        s.client.try_arbiter_refund(&id2, &s.arbiter),
        Err(Ok(Error::NotAuthorized))
    );
}

#[test]
fn payee_submits_delivery_proof() {
    let s = setup();
    let id = milestone_escrow(&s, None, &[100, 200]);
    let proof = BytesN::from_array(&s.env, &[7u8; 32]);

    // not funded yet
    assert_eq!(
        s.client.try_submit_work(&id, &s.alice, &0, &proof),
        Err(Ok(Error::WrongStatus))
    );
    s.client.fund(&id, &300);

    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_submit_work(&id, &stranger, &0, &proof),
        Err(Ok(Error::NotAuthorized))
    );
    assert_eq!(
        s.client.try_submit_work(&id, &s.alice, &2, &proof),
        Err(Ok(Error::InvalidMilestones))
    );

    assert_eq!(s.client.get_proof(&id, &0), None);
    s.client.submit_work(&id, &s.alice, &0, &proof);
    assert_eq!(s.client.get_proof(&id, &0), Some(proof.clone()));

    // once milestone 0 is released its proof is frozen
    s.client.release_milestone(&id, &s.payer);
    assert_eq!(
        s.client.try_submit_work(&id, &s.bob, &0, &proof),
        Err(Ok(Error::InvalidMilestones))
    );
    s.client.submit_work(&id, &s.bob, &1, &proof);
    assert_eq!(s.client.get_proof(&id, &1), Some(proof));
}

#[test]
fn milestone_release_emits_event() {
    let s = setup();
    let id = milestone_escrow(&s, None, &[250, 750]);
    s.client.fund(&id, &1_000);
    s.client.release_milestone(&id, &s.payer);
    let events = s.env.events().all();
    let found = events.events().iter().any(|e| {
        format!("{:?}", e).contains("ms_paid")
    });
    assert!(found, "ms_paid event not found");
}

#[test]
fn release_requires_caller_auth() {
    // No mocked auths: releasing as the payer without their signature must fail.
    let s = setup();
    let id = milestone_escrow(&s, None, &[100]);
    s.client.fund(&id, &100);
    s.env.set_auths(&[]);
    assert!(s.client.try_release_milestone(&id, &s.payer).is_err());
    assert_eq!(s.client.get(&id).released_count, 0);

    // Positive control: the same call succeeds once the payer authorizes exactly it.
    s.env.mock_auths(&[MockAuth {
        address: &s.payer,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "release_milestone",
            args: (id, s.payer.clone()).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.client.release_milestone(&id, &s.payer);
    assert_eq!(s.client.get(&id).status, Status::Released);
}
