#![cfg(test)]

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
