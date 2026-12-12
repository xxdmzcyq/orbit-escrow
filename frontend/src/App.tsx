import { useCallback, useEffect, useMemo, useState } from "react";
import {
  connectWallet, walletNetwork, getEscrow, getCount, getProof, invoke, sc, sha256File,
  short, fmtXlm, parseXlm, toHex, friendlyError, type Escrow,
} from "./chain";
import { CONTRACT_ID, EXPLORER, XLM_SAC } from "./config";

type LogItem = { t: string; msg: string; hash?: string; err?: boolean };

export default function App() {
  const [wallet, setWallet] = useState<string>();
  const [net, setNet] = useState<string>();
  const [log, setLog] = useState<LogItem[]>([]);
  const [busy, setBusy] = useState<string>();
  const [viewId, setViewId] = useState<bigint>(0n);
  const [reload, setReload] = useState(0);

  const push = (msg: string, hash?: string, err?: boolean) =>
    setLog((l) => [{ t: new Date().toLocaleTimeString(), msg, hash, err }, ...l].slice(0, 30));

  async function connect() {
    try {
      const a = await connectWallet();
      setWallet(a);
      const n = await walletNetwork();
      setNet(n);
      push(`Connected ${short(a, 6)} on ${n}`);
      if (n !== "TESTNET") push("Switch Freighter to Testnet — OrbitEscrow here is testnet-only.", undefined, true);
    } catch (e: any) {
      push(e.message ?? String(e), undefined, true);
    }
  }

  /** Run a signed contract call with busy state + log. */
  const run = useCallback(
    async (label: string, method: string, args: Parameters<typeof invoke>[2]) => {
      if (!wallet) { push("Connect Freighter first.", undefined, true); return undefined; }
      setBusy(label);
      try {
        push(`${label}: waiting for Freighter signature…`);
        const r = await invoke(wallet, method, args);
        push(`${label} ✓`, r.hash);
        setReload((x) => x + 1);
        return r;
      } catch (e: any) {
        push(`${label} failed: ${friendlyError(e.message ?? String(e))}`, undefined, true);
        return undefined;
      } finally {
        setBusy(undefined);
      }
    },
    [wallet],
  );

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>
            <i />
          </span>
          <div>
            <h1>OrbitEscrow</h1>
            <p>Milestone escrow with automatic split payouts for AI-agent work</p>
          </div>
        </div>
        <div className="topright">
          <a className="pill" href={`${EXPLORER}/contract/${CONTRACT_ID}`} target="_blank" rel="noreferrer">
            testnet · {short(CONTRACT_ID, 5)}
          </a>
          {wallet ? (
            <span className={`pill wallet ${net === "TESTNET" ? "ok" : "warn"}`}>
              {net} · {short(wallet, 5)}
            </span>
          ) : (
            <button className="primary" onClick={connect}>Connect Freighter</button>
          )}
        </div>
      </header>

      <main className="grid">
        <CreatePanel wallet={wallet} run={run} busy={busy} onCreated={(id) => setViewId(id)} />
        <EscrowPanel
          wallet={wallet} run={run} busy={busy} id={viewId} setId={setViewId} reload={reload} push={push}
        />
      </main>

      <section className="card log">
        <h2>Activity</h2>
        {log.length === 0 && <p className="muted">Transactions you sign appear here with explorer links.</p>}
        <ul>
          {log.map((l, i) => (
            <li key={i} className={l.err ? "err" : ""}>
              <span className="time">{l.t}</span> {l.msg}{" "}
              {l.hash && (
                <a href={`${EXPLORER}/tx/${l.hash}`} target="_blank" rel="noreferrer" className="mono">
                  {short(l.hash, 6)}
                </a>
              )}
            </li>
          ))}
        </ul>
      </section>
      <footer>
        Testnet only · no real funds. Contract source and tests:{" "}
        <a href="https://github.com/xxdmzcyq/orbit-escrow" target="_blank" rel="noreferrer">github.com/xxdmzcyq/orbit-escrow</a>
      </footer>
    </div>
  );
}

// ------------------------------------------------------------------ create
type Runner = (label: string, method: string, args: any[]) => Promise<{ hash: string; value: any } | undefined>;

function CreatePanel({ wallet, run, busy, onCreated }: {
  wallet?: string; run: Runner; busy?: string; onCreated: (id: bigint) => void;
}) {
  const [payees, setPayees] = useState([{ address: "", pct: "70" }, { address: "", pct: "30" }]);
  const [milestones, setMilestones] = useState(["4", "6"]);
  const [arbiter, setArbiter] = useState("");
  const [days, setDays] = useState("7");
  const [err, setErr] = useState<string>();

  const pctTotal = payees.reduce((s, p) => s + (Number(p.pct) || 0), 0);
  let msTotal = 0n;
  try { msTotal = milestones.reduce((s, m) => s + parseXlm(m || "0"), 0n); } catch { /* shown on submit */ }

  async function submit() {
    setErr(undefined);
    try {
      if (!wallet) throw new Error("Connect Freighter first.");
      const bps = payees.map((p) => Math.round(Number(p.pct) * 100));
      if (bps.reduce((a, b) => a + b, 0) !== 10_000) throw new Error("Shares must add up to exactly 100%.");
      const ms = milestones.map(parseXlm);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + Math.round(Number(days) * 86_400));
      const r = await run("Create escrow", "create_milestones", [
        sc.addr(wallet), sc.addr(XLM_SAC),
        sc.vec(payees.map((p, i) => sc.payee(p.address.trim(), bps[i]))),
        arbiter.trim() ? sc.addr(arbiter.trim()) : sc.none(),
        sc.u64(deadline), sc.vec(ms.map(sc.i128)),
      ]);
      if (r) onCreated(BigInt(r.value));
    } catch (e: any) {
      setErr(e.message ?? String(e));
    }
  }

  return (
    <section className="card">
      <h2>New escrow</h2>
      <p className="muted">You are the payer. Token: native XLM. The contract uses the standard SEP-41 token interface.</p>

      <label className="lbl">Payees <span className={pctTotal === 100 ? "ok" : "warn"}>{pctTotal}% / 100%</span></label>
      {payees.map((p, i) => (
        <div className="row" key={i}>
          <input className="mono grow" placeholder="G… payee address" value={p.address}
            onChange={(e) => setPayees(payees.map((q, j) => (j === i ? { ...q, address: e.target.value } : q)))} />
          <input className="pct" value={p.pct}
            onChange={(e) => setPayees(payees.map((q, j) => (j === i ? { ...q, pct: e.target.value } : q)))} />
          <span className="unit">%</span>
          {payees.length > 1 && <button className="ghost" onClick={() => setPayees(payees.filter((_, j) => j !== i))}>×</button>}
        </div>
      ))}
      {payees.length < 20 && <button className="ghost add" onClick={() => setPayees([...payees, { address: "", pct: "0" }])}>+ payee</button>}

      <label className="lbl">Milestones <span className="muted">total {fmtXlm(msTotal)} XLM</span></label>
      <div className="chips">
        {milestones.map((m, i) => (
          <div className="chip" key={i}>
            <span>M{i + 1}</span>
            <input value={m} onChange={(e) => setMilestones(milestones.map((x, j) => (j === i ? e.target.value : x)))} />
            <span className="unit">XLM</span>
            {milestones.length > 1 && <button className="ghost" onClick={() => setMilestones(milestones.filter((_, j) => j !== i))}>×</button>}
          </div>
        ))}
        {milestones.length < 10 && <button className="ghost add" onClick={() => setMilestones([...milestones, "1"])}>+ milestone</button>}
      </div>

      <div className="row two">
        <div className="grow">
          <label className="lbl">Arbiter <span className="muted">optional</span></label>
          <input className="mono" placeholder="G… arbiter address" value={arbiter} onChange={(e) => setArbiter(e.target.value)} />
        </div>
        <div>
          <label className="lbl">Refund after</label>
          <div className="row"><input className="pct" value={days} onChange={(e) => setDays(e.target.value)} /><span className="unit">days</span></div>
        </div>
      </div>

      {err && <p className="error">{err}</p>}
      <button className="primary wide" disabled={!!busy} onClick={submit}>
        {busy === "Create escrow" ? "Signing…" : "Create escrow"}
      </button>
      <p className="muted small">Next: fund it with exactly the milestone total, then release milestone by milestone.</p>
    </section>
  );
}

// ------------------------------------------------------------------ view
function EscrowPanel({ wallet, run, busy, id, setId, reload, push }: {
  wallet?: string; run: Runner; busy?: string; id: bigint; setId: (n: bigint) => void; reload: number;
  push: (m: string, h?: string, e?: boolean) => void;
}) {
  const [escrow, setEscrow] = useState<Escrow>();
  const [proofs, setProofs] = useState<(string | null)[]>([]);
  const [count, setCount] = useState<bigint>();
  const [loadErr, setLoadErr] = useState<string>();
  const [idText, setIdText] = useState(id.toString());

  useEffect(() => setIdText(id.toString()), [id]);
  useEffect(() => {
    let live = true;
    setLoadErr(undefined);
    (async () => {
      try {
        const [e, c] = await Promise.all([getEscrow(id), getCount()]);
        const ps = await Promise.all(e.milestones.map((_, i) => getProof(id, i)));
        if (live) { setEscrow(e); setProofs(ps); setCount(c); }
      } catch (err: any) {
        if (live) { setEscrow(undefined); setLoadErr(err.message ?? String(err)); }
      }
    })();
    return () => { live = false; };
  }, [id, reload]);

  const role = useMemo(() => {
    if (!escrow || !wallet) return { payer: false, arbiter: false, payee: false };
    return {
      payer: escrow.payer === wallet,
      arbiter: escrow.arbiter === wallet,
      payee: escrow.payees.some((p) => p.address === wallet),
    };
  }, [escrow, wallet]);

  const total = escrow ? escrow.milestones.reduce((a, b) => a + b, 0n) : 0n;
  const deadlinePassed = escrow ? Date.now() / 1000 >= Number(escrow.deadline) : false;
  const next = escrow?.released_count ?? 0;

  async function onProof(f: File | undefined) {
    if (!f || !escrow || !wallet) return;
    const h = await sha256File(f);
    push(`SHA-256 of ${f.name}: ${toHex(h).slice(0, 16)}…`);
    await run(`Submit proof M${next + 1}`, "submit_work", [sc.u64(id), sc.addr(wallet), sc.u32(next), sc.bytes(h)]);
  }

  return (
    <section className="card">
      <div className="viewhead">
        <h2>Escrow</h2>
        <div className="row">
          <button className="ghost" disabled={id === 0n} onClick={() => setId(id - 1n)}>‹</button>
          <input className="idinput mono" value={idText} onChange={(e) => setIdText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && /^\d+$/.test(idText) && setId(BigInt(idText))} />
          <button className="ghost" onClick={() => setId(id + 1n)} disabled={count !== undefined && id + 1n >= count}>›</button>
          {count !== undefined && count > 0n && <button className="ghost" onClick={() => setId(count - 1n)}>latest</button>}
        </div>
      </div>

      {loadErr && <p className="error">{loadErr}</p>}
      {!escrow && !loadErr && <p className="muted">Loading from testnet…</p>}

      {escrow && (
        <>
          <div className="statusline">
            <span className={`status s-${escrow.status}`}>{escrow.status}</span>
            <span className="big">{fmtXlm(escrow.released_amount)} <small>/ {fmtXlm(total)} XLM released</small></span>
          </div>
          <div className="bar"><i style={{ width: total ? `${Number((escrow.released_amount * 1000n) / total) / 10}%` : "0%" }} /></div>

          <ol className="milestones">
            {escrow.milestones.map((m, i) => {
              const state = i < escrow.released_count ? "paid" : i === next && escrow.status === "Funded" ? "next" : "pending";
              return (
                <li key={i} className={state}>
                  <div className="mhead">
                    <b>M{i + 1}</b> <span>{fmtXlm(m)} XLM</span> <em>{state}</em>
                  </div>
                  <div className="mono small proof">
                    {proofs[i] ? <>proof {proofs[i]!.slice(0, 20)}…</> : <span className="muted">no delivery proof</span>}
                  </div>
                </li>
              );
            })}
          </ol>

          <dl className="facts">
            <dt>Payer</dt><dd className="mono">{short(escrow.payer, 6)}{role.payer && <b className="you">you</b>}</dd>
            <dt>Payees</dt>
            <dd>
              {escrow.payees.map((p) => (
                <div key={p.address} className="mono">
                  {short(p.address, 6)} · {p.share_bps / 100}%{wallet === p.address && <b className="you">you</b>}
                </div>
              ))}
            </dd>
            <dt>Arbiter</dt><dd className="mono">{escrow.arbiter ? short(escrow.arbiter, 6) : "—"}{role.arbiter && <b className="you">you</b>}</dd>
            <dt>Refund after</dt><dd>{new Date(Number(escrow.deadline) * 1000).toLocaleString()}{deadlinePassed && " (passed)"}</dd>
          </dl>

          <div className="actions">
            {escrow.status === "Created" && role.payer && (
              <>
                <button className="primary" disabled={!!busy}
                  onClick={() => run(`Fund ${fmtXlm(total)} XLM`, "fund", [sc.u64(id), sc.i128(total)])}>
                  Fund {fmtXlm(total)} XLM
                </button>
                <button className="ghost" disabled={!!busy} onClick={() => run("Cancel", "cancel", [sc.u64(id)])}>Cancel</button>
              </>
            )}
            {escrow.status === "Funded" && (role.payer || role.arbiter) && (
              <>
                <button className="primary" disabled={!!busy}
                  onClick={() => run(`Release M${next + 1}`, "release_milestone", [sc.u64(id), sc.addr(wallet!)])}>
                  Release M{next + 1} · {fmtXlm(escrow.milestones[next])} XLM
                </button>
                {escrow.milestones.length - next > 1 && (
                  <button className="ghost" disabled={!!busy}
                    onClick={() => run("Release all remaining", "release", [sc.u64(id), sc.addr(wallet!)])}>
                    Release all
                  </button>
                )}
              </>
            )}
            {escrow.status === "Funded" && role.payer && deadlinePassed && (
              <button className="ghost" disabled={!!busy} onClick={() => run("Refund", "refund", [sc.u64(id)])}>Refund remaining</button>
            )}
            {escrow.status === "Funded" && role.arbiter && (
              <button className="ghost" disabled={!!busy}
                onClick={() => run("Arbiter refund", "arbiter_refund", [sc.u64(id), sc.addr(wallet!)])}>
                Arbiter refund
              </button>
            )}
            {escrow.status === "Funded" && role.payee && (
              <label className="ghost file">
                Submit delivery proof for M{next + 1}
                <input type="file" hidden onChange={(e) => onProof(e.target.files?.[0])} />
              </label>
            )}
            {wallet && !role.payer && !role.arbiter && !role.payee && (
              <p className="muted small">Your wallet has no role in this escrow — view only.</p>
            )}
            {!wallet && <p className="muted small">Connect Freighter to act on this escrow.</p>}
          </div>
        </>
      )}
    </section>
  );
}
