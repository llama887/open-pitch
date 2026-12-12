import { useRef, useState } from "react";
import { FileUp, Download, RotateCcw, ShieldCheck } from "lucide-react";
import type { CompetitionTrackId } from "../../lib/site";
import grf from "../../../public/starters/grf.py?raw";
import go2 from "../../../public/starters/go2.py?raw";

interface Receipt {
  id: string;
  name: string;
  validationStatus: string;
  fileSha256: string;
  validation?: { message: string };
}

export default function FunctionForm({track}: {track: CompetitionTrackId}) {
  const football = track === "puffer-grf";
  const starter = football ? grf : go2;
  const [source, setSource] = useState(starter);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const size = new TextEncoder().encode(source).length;

  function change(value: string) {
    setSource(value);
    setError("");
    setReceipt(null);
  }
  async function readFile(file?: File) {
    if (!file) return;
    if (file.size > 32768 || !file.name.toLowerCase().endsWith(".py")) {
      setError("Choose a single .py file up to 32 KiB.");
      return;
    }
    try {
      change(new TextDecoder("utf-8", {fatal:true}).decode(await file.arrayBuffer()));
    } catch { setError("Use a UTF-8 encoded Python file."); }
  }
  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setReceipt(null);
    try {
      const r = await fetch("/api/functions", {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({track,name,source})});
      const body = await r.json();
      if (!r.ok) throw Error(body.error || "Unable to submit the function.");
      setReceipt(body.policy);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to submit the function.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
    <form onSubmit={submit} className="card min-w-0 p-5 sm:p-7">
      <label className="block text-sm font-bold">Policy name
        <input value={name} placeholder={football?"e.g. Touchline FC":"e.g. Four Paws"} required minLength={2} maxLength={80}
          disabled={busy} onChange={e=>{setName(e.target.value);setReceipt(null)}}
          className="block mt-2 h-11 w-full rounded-md px-3 border border-line-strong bg-surface font-normal"/>
      </label>
      <div className="mt-6 mb-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-bold">
        <label htmlFor={"function-editor-" + track} className="mr-auto">Python source</label>
        <input type="file" accept=".py" hidden ref={picker} aria-label="Choose Python file"
          onChange={e=>{void readFile(e.target.files?.[0]); e.target.value=""}} />
        <button className="inline-flex items-center gap-1 hover:underline" type="button" disabled={busy} onClick={()=>picker.current?.click()}><FileUp size={16}/> Load .py</button>
        <button className="inline-flex items-center gap-1 hover:underline" type="button" disabled={busy || source===starter}
          onClick={()=>{if (!source.trim() || window.confirm("Replace the editor contents with the starter?")) change(starter)}}><RotateCcw size={15}/> Reset example</button>
      </div>
      <textarea id={"function-editor-" + track} value={source} onChange={e=>change(e.target.value)} required disabled={busy}
        rows={13} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-describedby={"function-size-" + track}
        className="block w-full min-w-0 rounded-md bg-[#1c1d1b] text-[#f6f2df] font-mono text-[.84rem] p-4 leading-relaxed" />
      <div id={"function-size-" + track} className="mt-2 flex flex-wrap justify-between gap-2 text-xs font-mono text-muted">
        <span>policy(obs) · Python 3.12</span><span className={size>32768?"text-bad":""}>{size.toLocaleString("en-US")} / 32,768 bytes</span>
      </div>
      <p className="mt-5 mb-4 text-sm text-muted">The policy name and check status are public. Source files stay private. Sandbox checks use sample observations and leave standings unchanged.</p>
      <button type="submit" className="btn btn-primary" disabled={busy || !source.trim() || size>32768}>
        {busy ? "Submitting function…" : "Submit function →"}
      </button>
      {error && <p role="alert" className="text-bad font-bold mt-4">{error}</p>}
      {receipt && <div role="status" className="mt-5 border-t border-line pt-4 break-words">
        <h3 className="font-bold">{receipt.name} · {receipt.validationStatus === "valid" ? "Sandbox passed" : receipt.validationStatus === "failed" ? "Check failed" : "Pending review"}</h3>
        <p className="my-2 text-sm">{receipt.validation?.message}</p>
        <p className="text-xs font-mono text-muted mb-3">SHA-256 {receipt.fileSha256.slice(0,16)}…</p>
        {receipt.validationStatus === "valid" && <a href={"/compare/?track="+track+"&a="+receipt.id} className="font-bold underline">Open in Compare →</a>}
      </div>}
    </form>
    <aside className="self-start space-y-5">
      <section className="card p-6 text-sm leading-relaxed">
        <p className="eyebrow">{football ? "GRF / 11v11" : "Go2 / 2v2"}</p>
        <h2 className="h-display mt-2 text-3xl">Function guide</h2>
        <p className="my-3">Write <code>policy(obs)</code> for one {football?"player":"robot"}. Transform the input however you like before returning the action.</p>
        <strong>Observation</strong><p className="mb-3 text-muted">{football?"115 floats in Simple115v2 order. Ball position starts at index 88. The active player is encoded in obs[97:108].":"78 floats per robot, including body state, ball, goal, teammate and opponent features."}</p>
        <strong>Return value</strong><p className="mb-4 text-muted">{football?"One integer from 0 to 18. For example, 5 runs right and 12 shoots.":"A list of 12 normalized joint velocity commands, each between −1 and 1."}</p>
        <a className="flex gap-2 items-center font-bold hover:underline" href={football?"/starters/grf.py":"/starters/go2.py"} download><Download size={16}/> Download starter</a>
        <a className="inline-block font-bold mt-3 hover:underline" href="https://github.com/llama887/open-pitch/blob/main/docs/policies.md">Full reference ↗</a>
      </section>
      <section className="card p-6 text-sm leading-relaxed">
        <h3 className="flex items-center gap-2 font-bold"><ShieldCheck size={19}/> Sandbox limits</h3>
        <p className="my-2 text-muted">One UTF-8 file. Use built-ins and bundled modules like math. No network, host files, pip installs or printing. Each team gets 96 MiB of guest memory and 500 ms per batch.</p>
        <p>Checks are limited. Submissions wait for review when capacity is used. An operator approves native matches.</p>
      </section>
    </aside>
  </div>;
}
