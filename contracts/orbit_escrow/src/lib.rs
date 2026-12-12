#![no_std]
//! OrbitEscrow v2 — milestone escrow with automatic split payouts for AI-agent work.
//!
//! A payer creates an escrow naming one or more payees and their shares in
//! basis points, optionally splits the budget into 1–10 milestones, funds it
//! with any Stellar token (e.g. XLM or USDC), and releases milestone by
//! milestone as work is accepted. Every release splits that milestone across
//! payees automatically. Payees can anchor a delivery proof (a 32-byte hash)
//! on-chain per milestone. If the deadline passes, the payer can refund
//! whatever has not been released; an optional arbiter can release or refund
//! at any time to settle disputes.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, BytesN,
    Env, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    InvalidShares = 2,
    InvalidAmount = 3,
    InvalidDeadline = 4,
    WrongStatus = 5,
    NotAuthorized = 6,
    DeadlineNotReached = 7,
    AlreadyFunded = 8,
    InvalidMilestones = 9,
}

const MAX_MILESTONES: u32 = 10;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Created,
    Funded,
    Released,
    Refunded,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payee {
    pub address: Address,
    /// Share of the payout in basis points (10_000 = 100%).
    pub share_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Escrow {
    pub payer: Address,
    pub token: Address,
    pub payees: Vec<Payee>,
    pub arbiter: Option<Address>,
    /// Total funded amount (sum of milestones once funded).
    pub amount: i128,
    pub deadline: u64,
    pub status: Status,
    /// Milestone amounts. Empty until funded for escrows made with `create`
    /// (v1 style); `fund` then sets a single milestone equal to the amount.
    pub milestones: Vec<i128>,
    /// Number of milestones already paid out.
    pub released_count: u32,
    /// Sum already paid out to payees.
    pub released_amount: i128,
}

#[contracttype]
enum DataKey {
    NextId,
    Escrow(u64),
    Proof(u64, u32),
}

const DAY_LEDGERS: u32 = 17_280; // ~5s per ledger

#[contract]
pub struct OrbitEscrow;

#[contractimpl]
impl OrbitEscrow {
    /// Create a single-payout escrow (v1 interface). Shares must sum to
    /// exactly 10_000 bps. `deadline` is a Unix timestamp after which the
    /// payer may refund. The amount is set later by `fund`.
    pub fn create(
        env: Env,
        payer: Address,
        token: Address,
        payees: Vec<Payee>,
        arbiter: Option<Address>,
        deadline: u64,
    ) -> Result<u64, Error> {
        Self::create_inner(&env, payer, token, payees, arbiter, deadline, Vec::new(&env))
    }

    /// Create a milestone escrow: `milestones` holds 1–10 positive amounts
    /// that are released one at a time, in order. `fund` must deposit
    /// exactly their sum.
    pub fn create_milestones(
        env: Env,
        payer: Address,
        token: Address,
        payees: Vec<Payee>,
        arbiter: Option<Address>,
        deadline: u64,
        milestones: Vec<i128>,
    ) -> Result<u64, Error> {
        if milestones.is_empty() || milestones.len() > MAX_MILESTONES {
            return Err(Error::InvalidMilestones);
        }
        Self::create_inner(&env, payer, token, payees, arbiter, deadline, milestones)
    }

    /// Fund a created escrow, pulling `amount` of its token from the payer.
    pub fn fund(env: Env, id: u64, amount: i128) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.payer.require_auth();
        if escrow.status != Status::Created {
            return Err(Error::AlreadyFunded);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if escrow.milestones.is_empty() {
            escrow.milestones = Vec::from_array(&env, [amount]);
        } else if amount != Self::sum(&escrow.milestones)? {
            return Err(Error::InvalidAmount);
        }
        let client = token::Client::new(&env, &escrow.token);
        client.transfer(&escrow.payer, &env.current_contract_address(), &amount);
        escrow.amount = amount;
        escrow.status = Status::Funded;
        Self::save(&env, id, &escrow);
        env.events().publish((symbol_short!("funded"), id), amount);
        Ok(())
    }

    /// Release the next pending milestone, splitting it across payees by
    /// share. Callable by the payer, or by the arbiter if one was set. When
    /// the last milestone is paid the escrow becomes `Released`.
    pub fn release_milestone(env: Env, id: u64, caller: Address) -> Result<u32, Error> {
        caller.require_auth();
        let mut escrow = Self::load(&env, id)?;
        Self::check_releaser(&escrow, &caller)?;
        let index = escrow.released_count;
        let amount = escrow.milestones.get(index).ok_or(Error::WrongStatus)?;
        Self::payout(&env, &escrow, amount);
        escrow.released_count += 1;
        escrow.released_amount += amount;
        if escrow.released_count == escrow.milestones.len() {
            escrow.status = Status::Released;
        }
        Self::save(&env, id, &escrow);
        env.events()
            .publish((symbol_short!("ms_paid"), id), (index, amount));
        Ok(index)
    }

    /// Release everything not yet released in one split payout (v1
    /// interface; also settles all remaining milestones at once).
    /// Callable by the payer, or by the arbiter if one was set. The last
    /// payee receives any rounding remainder so the full amount is paid out.
    pub fn release(env: Env, id: u64, caller: Address) -> Result<(), Error> {
        caller.require_auth();
        let mut escrow = Self::load(&env, id)?;
        Self::check_releaser(&escrow, &caller)?;
        let remaining = escrow.amount - escrow.released_amount;
        Self::payout(&env, &escrow, remaining);
        escrow.released_count = escrow.milestones.len();
        escrow.released_amount = escrow.amount;
        escrow.status = Status::Released;
        Self::save(&env, id, &escrow);
        env.events()
            .publish((symbol_short!("released"), id), remaining);
        Ok(())
    }

    /// A payee anchors a delivery proof (e.g. the SHA-256 of the delivered
    /// artifact) for a not-yet-released milestone. Can be resubmitted until
    /// that milestone is released. Releasing does not require a proof; it is
    /// an auditable record the payer or arbiter can check before releasing.
    pub fn submit_work(
        env: Env,
        id: u64,
        payee: Address,
        milestone: u32,
        proof: BytesN<32>,
    ) -> Result<(), Error> {
        payee.require_auth();
        let escrow = Self::load(&env, id)?;
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if !escrow.payees.iter().any(|p| p.address == payee) {
            return Err(Error::NotAuthorized);
        }
        if milestone < escrow.released_count || milestone >= escrow.milestones.len() {
            return Err(Error::InvalidMilestones);
        }
        let key = DataKey::Proof(id, milestone);
        env.storage().persistent().set(&key, &proof);
        env.storage()
            .persistent()
            .extend_ttl(&key, DAY_LEDGERS * 30, DAY_LEDGERS * 60);
        env.events()
            .publish((symbol_short!("delivered"), id), (milestone, proof));
        Ok(())
    }

    /// Read the delivery proof anchored for a milestone, if any.
    pub fn get_proof(env: Env, id: u64, milestone: u32) -> Option<BytesN<32>> {
        env.storage().persistent().get(&DataKey::Proof(id, milestone))
    }

    /// Refund whatever has not been released back to the payer once the
    /// deadline has passed. Milestones already paid stay paid.
    pub fn refund(env: Env, id: u64) -> Result<i128, Error> {
        let escrow = Self::load(&env, id)?;
        escrow.payer.require_auth();
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < escrow.deadline {
            return Err(Error::DeadlineNotReached);
        }
        Ok(Self::refund_remaining(&env, id, escrow))
    }

    /// Dispute resolution: the arbiter refunds whatever has not been
    /// released back to the payer, at any time.
    pub fn arbiter_refund(env: Env, id: u64, arbiter: Address) -> Result<i128, Error> {
        arbiter.require_auth();
        let escrow = Self::load(&env, id)?;
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if escrow.arbiter.as_ref() != Some(&arbiter) {
            return Err(Error::NotAuthorized);
        }
        Ok(Self::refund_remaining(&env, id, escrow))
    }

    /// Cancel an escrow that was never funded.
    pub fn cancel(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.payer.require_auth();
        if escrow.status != Status::Created {
            return Err(Error::WrongStatus);
        }
        escrow.status = Status::Cancelled;
        Self::save(&env, id, &escrow);
        env.events().publish((symbol_short!("cancelled"), id), ());
        Ok(())
    }

    /// Read an escrow by id.
    pub fn get(env: Env, id: u64) -> Result<Escrow, Error> {
        Self::load(&env, id)
    }

    /// Total number of escrows ever created.
    pub fn count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
    }
}

impl OrbitEscrow {
    #[allow(clippy::too_many_arguments)]
    fn create_inner(
        env: &Env,
        payer: Address,
        token: Address,
        payees: Vec<Payee>,
        arbiter: Option<Address>,
        deadline: u64,
        milestones: Vec<i128>,
    ) -> Result<u64, Error> {
        payer.require_auth();
        if payees.is_empty() || payees.len() > 20 {
            return Err(Error::InvalidShares);
        }
        let mut total: u32 = 0;
        for p in payees.iter() {
            if p.share_bps == 0 {
                return Err(Error::InvalidShares);
            }
            total = total.checked_add(p.share_bps).ok_or(Error::InvalidShares)?;
        }
        if total != 10_000 {
            return Err(Error::InvalidShares);
        }
        if deadline <= env.ledger().timestamp() {
            return Err(Error::InvalidDeadline);
        }
        for m in milestones.iter() {
            if m <= 0 {
                return Err(Error::InvalidMilestones);
            }
        }
        Self::sum(&milestones)?;

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        let escrow = Escrow {
            payer,
            token,
            payees,
            arbiter,
            amount: 0,
            deadline,
            status: Status::Created,
            milestones,
            released_count: 0,
            released_amount: 0,
        };
        env.storage().persistent().set(&DataKey::Escrow(id), &escrow);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        Self::extend_ttl(env, id);
        env.events()
            .publish((symbol_short!("created"), id), escrow.payer.clone());
        Ok(id)
    }

    fn sum(milestones: &Vec<i128>) -> Result<i128, Error> {
        let mut total: i128 = 0;
        for m in milestones.iter() {
            total = total.checked_add(m).ok_or(Error::InvalidMilestones)?;
        }
        Ok(total)
    }

    fn check_releaser(escrow: &Escrow, caller: &Address) -> Result<(), Error> {
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        let is_arbiter = escrow.arbiter.as_ref() == Some(caller);
        if *caller != escrow.payer && !is_arbiter {
            return Err(Error::NotAuthorized);
        }
        Ok(())
    }

    /// Split `amount` across payees by share; the last payee absorbs the
    /// rounding remainder so exactly `amount` leaves the contract.
    fn payout(env: &Env, escrow: &Escrow, amount: i128) {
        let client = token::Client::new(env, &escrow.token);
        let n = escrow.payees.len();
        let mut paid: i128 = 0;
        for (i, payee) in escrow.payees.iter().enumerate() {
            let share = if (i as u32) == n - 1 {
                amount - paid
            } else {
                amount * payee.share_bps as i128 / 10_000
            };
            if share > 0 {
                client.transfer(&env.current_contract_address(), &payee.address, &share);
            }
            paid += share;
        }
    }

    fn refund_remaining(env: &Env, id: u64, mut escrow: Escrow) -> i128 {
        let remaining = escrow.amount - escrow.released_amount;
        if remaining > 0 {
            token::Client::new(env, &escrow.token).transfer(
                &env.current_contract_address(),
                &escrow.payer,
                &remaining,
            );
        }
        escrow.status = Status::Refunded;
        Self::save(env, id, &escrow);
        env.events()
            .publish((symbol_short!("refunded"), id), remaining);
        remaining
    }

    fn load(env: &Env, id: u64) -> Result<Escrow, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Escrow(id))
            .ok_or(Error::NotFound)
    }

    fn save(env: &Env, id: u64, escrow: &Escrow) {
        env.storage().persistent().set(&DataKey::Escrow(id), escrow);
        Self::extend_ttl(env, id);
    }

    fn extend_ttl(env: &Env, id: u64) {
        env.storage().persistent().extend_ttl(
            &DataKey::Escrow(id),
            DAY_LEDGERS * 30,
            DAY_LEDGERS * 60,
        );
    }
}

mod test;
