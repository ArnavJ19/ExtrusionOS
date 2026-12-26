import Link from "next/link";
import { SALES_STEPS } from "@/lib/trade/message-text";
import { when } from "@/lib/trade/model";
import { tradeSay, tradeText } from "@/lib/trade/server";

const STATE: Record<string, string> = { waiting: "Is being fetched", read: "Read", person: "Please look at it yourself", refused: "Not accepted", failed: "Did not arrive" };
/** The files of one message: what they are, whether their text was read, and a link where the file is kept. */
export async function MessageFiles({ files }: { files?: any[] | null }) {
  const t = await tradeText(), say = await tradeSay(); if (!files?.length) return null;
  return <ul className="mt-2 space-y-1 text-xs">{files.map(f => <li key={f.id} className="[overflow-wrap:anywhere]">{f.kept ? <a className="inline-flex min-h-6 items-center font-bold underline" href={`/api/ims/inbox/file?id=${f.id}`} target="_blank" rel="noreferrer">{f.name}</a> : <b>{f.name}</b>} · {t(STATE[f.status] ?? f.status)}{f.note ? <span className="block text-slate-700">{say(f.note)}</span> : null}{f.text ? <details className="mt-1"><summary className="cursor-pointer py-1 font-semibold">{t("Text of the file")}</summary><p className="max-h-60 overflow-auto whitespace-pre-wrap rounded-xl bg-white p-2" tabIndex={0}>{f.text}</p></details> : null}</li>)}</ul>;
}
export async function SalesSteps({ rows, talk }: { rows: any[]; talk?: boolean }) {
  const t = await tradeText(), say = await tradeSay(), who: Record<string, string> = { ai: "AI", customer: "Customer", person: "A person", system: "System" };
  return <ol className="space-y-3 text-sm">{rows.map(x => <li key={x.id} className="border-l-2 border-slate-200 pl-3"><b>{t(SALES_STEPS[x.step] ?? x.step)}</b>{x.doc_no ? <> · <Link className="underline" href={`/ims/documents/${x.doc_id}`}>{x.doc_no}</Link></> : null}{x.note && x.step !== "read" ? <span className="block [overflow-wrap:anywhere]">{x.actor === "customer" ? `“${x.note}”` : say(x.note, x.actor === "person")}</span> : null}<span className="block text-xs text-slate-600">{x.by ?? t(who[x.actor])} · {when(x.at)}{talk ? <> · <Link className="underline" href={`/ims/inbox/${x.conversation_id}`}>{x.name}</Link></> : null}</span></li>)}</ol>;
}
