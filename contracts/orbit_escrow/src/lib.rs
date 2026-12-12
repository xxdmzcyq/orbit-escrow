#![no_std]
//! OrbitEscrow — milestone escrow with automatic split payouts for AI-agent work.
//!
//! A payer creates an escrow naming one or more payees and their shares in
//! basis points, funds it with any Stellar token (e.g. XLM or USDC), and
//! releases it once the work is accepted. On release the contract splits the
//! balance across payees automatically. If the deadline passes without a
//! release, the payer can refund. An optional arbiter may release on the
//! payer's behalf (useful when an agent platform verifies delivery).

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env, Vec,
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
}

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
    pub amount: i128,
    pub deadline: u64,
    pub status: Status,
}

#[contracttype]
enum DataKey {
    NextId,
    Escrow(u64),
}

const DAY_LEDGERS: u32 = 17_280; // ~5s per ledger

#[contract]
pub struct OrbitEscrow;

#[contractimpl]
impl OrbitEscrow {
    /// Create an escrow. Shares must sum to exactly 10_000 bps.
    /// `deadline` is a Unix timestamp after which the payer may refund.
    pub fn create(
        env: Env,
        payer: Address,
        token: Address,
        payees: Vec<Payee>,
        arbiter: Option<Address>,
        deadline: u64,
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

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        let escrow = Escrow {
            payer,
            token,
            payees,
            arbiter,
            amount: 0,
            deadline,
            status: Status::Created,
        };
        env.storage().persistent().set(&DataKey::Escrow(id), &escrow);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        Self::extend_ttl(&env, id);
        env.events()
            .publish((symbol_short!("created"), id), escrow.payer.clone());
        Ok(id)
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
        let client = token::Client::new(&env, &escrow.token);
        client.transfer(&escrow.payer, &env.current_contract_address(), &amount);
        escrow.amount = amount;
        escrow.status = Status::Funded;
        Self::save(&env, id, &escrow);
        env.events().publish((symbol_short!("funded"), id), amount);
        Ok(())
    }

    /// Release a funded escrow, splitting the balance across payees by share.
    /// Callable by the payer, or by the arbiter if one was set. The last
    /// payee receives any rounding remainder so the full amount is paid out.
    pub fn release(env: Env, id: u64, caller: Address) -> Result<(), Error> {
        caller.require_auth();
        let mut escrow = Self::load(&env, id)?;
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        let is_arbiter = escrow.arbiter.as_ref() == Some(&caller);
        if caller != escrow.payer && !is_arbiter {
            return Err(Error::NotAuthorized);
        }
        let client = token::Client::new(&env, &escrow.token);
        let n = escrow.payees.len();
        let mut paid: i128 = 0;
        for (i, payee) in escrow.payees.iter().enumerate() {
            let share = if (i as u32) == n - 1 {
                escrow.amount - paid
            } else {
                escrow.amount * payee.share_bps as i128 / 10_000
            };
            if share > 0 {
                client.transfer(&env.current_contract_address(), &payee.address, &share);
            }
            paid += share;
        }
        escrow.status = Status::Released;
        Self::save(&env, id, &escrow);
        env.events()
            .publish((symbol_short!("released"), id), escrow.amount);
        Ok(())
    }

    /// Refund a funded escrow back to the payer once the deadline has passed.
    pub fn refund(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.payer.require_auth();
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < escrow.deadline {
            return Err(Error::DeadlineNotReached);
        }
        let client = token::Client::new(&env, &escrow.token);
        client.transfer(
            &env.current_contract_address(),
            &escrow.payer,
            &escrow.amount,
        );
        escrow.status = Status::Refunded;
        Self::save(&env, id, &escrow);
        env.events()
            .publish((symbol_short!("refunded"), id), escrow.amount);
        Ok(())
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
