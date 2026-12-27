import { useEffect, useRef, useState } from "react";
import { api, sse } from "./api";
import type { Msg, Order, Preview, ToolTrace } from "./types";

const rupees = (n: number) => "₹" + n.toLocaleString("en-IN");
const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const STEP_LABEL: Record<string, string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled" };

function summarise(t: ToolTrace): string {
  const r: any = t.result;
  if (t.ok === undefined) return "running…";
  if (!t.ok) return r?.error?.code ? `${r.error.code}: ${r.error.message}` : "failed";
  switch (t.name) {
    case "search_restaurants":
      return `${r.total_matches} restaurant${r.total_matches === 1 ? "" : "s"}${r.restaurants?.[0] ? `, top: ${r.restaurants[0].name}` : ""}`;
    case "get_menu":
      return `${r.restaurant?.name}: ${r.item_count} items`;
    case "add_to_cart":
    case "remove_from_cart":
    case "clear_cart":
    case "view_cart":
      return r.cart?.items?.length ? `${r.cart.item_count} item(s), ${rupees(r.cart.total)}` : "cart is empty";
    case "preview_order":
      return `${rupees(r.order_preview.total)}, waiting for your yes`;
    case "place_order":
      return `order ${r.order.order_id} placed`;
    case "track_order":
    case "cancel_order":
      return STEP_LABEL[r.order.status] ?? r.order.status;
    default:
      return "ok";
  }
}

function argsLine(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  return Object.entries(args as Record<string, unknown>)
    .map(([k, v]) => `${k}=${typeof v === "string" ? `"${v.length > 18 && k === "confirmation_id" ? v.slice(0, 10) + "…" : v}"` : JSON.stringify(v)}`)
    .join(", ");
}

/** G1: a readable trace of every tool call, expandable to the raw JSON. */
function Trace({ tools }: { tools: ToolTrace[] }) {
  if (!tools.length) return null;
  return (
    <ol className="trace" aria-label="Tool calls">
      {tools.map((t) => (
        <li key={t.id} className={t.ok === undefined ? "run" : t.ok ? "ok" : "fail"}>
          <details>
            <summary>
              <span className="dot" aria-hidden />
              <code>{t.name}</code>
              <span className="args">({argsLine(t.args)})</span>
              <span className="sum">→ {summarise(t)}</span>
              {t.by === "runtime" && <span className="tag" title="Called by the app after your confirmation, not by the model">app</span>}
              {t.ms !== undefined && <span className="ms">{t.ms} ms</span>}
            </summary>
            <pre>{JSON.stringify({ arguments: t.args, result: t.result }, null, 2)}</pre>
          </details>
        </li>
      ))}
    </ol>
  );
}

function PreviewCard({ preview, active, onYes, onChange }: { preview: Preview; active: boolean; onYes: () => void; onChange: () => void }) {
  const c = preview.order_preview;
  return (
    <div className="card preview">
      <div className="card-head">
        <strong>{c.restaurant?.name}</strong>
        <span>{c.eta_min != null ? `~${c.eta_min} min` : ""}</span>
      </div>
      <ul className="lines">
        {c.items.map((i) => (
          <li key={i.dish_id}>
            <span className={`veg ${i.veg_type}`} title={i.veg_type} aria-label={i.veg_type} />
            <span className="grow">{i.quantity} × {i.name}</span>
            <span>{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <div className="total">
        <span>Total</span>
        <strong>{rupees(c.total)}</strong>
      </div>
      <p className="muted">Deliver to {c.deliver_to}</p>
      {preview.requires_reconfirmation && (
        <p className="warn">
          {preview.reconfirmation_reasons.includes("HIGH_VALUE") && `Above ${rupees(c.budget.high_value_threshold)}. `}
          {preview.reconfirmation_reasons.includes("OVER_PROFILE_BUDGET") && c.budget.profile_budget != null && `Above your ${rupees(c.budget.profile_budget)} budget. `}
          You'll be asked to confirm twice.
        </p>
      )}
      {active && (
        <div className="actions">
          <button className="primary" onClick={onYes}>Yes, place order</button>
          <button className="ghost" onClick={onChange}>Change something</button>
        </div>
      )}
    </div>
  );
}

/** G3: live order status pushed over SSE into the conversation. */
function OrderCard({ initial, token }: { initial: Order; token: string }) {
  const [order, setOrder] = useState(initial);
  const [err, setErr] = useState("");
  useEffect(() => {
    const ac = new AbortController();
    sse(`/api/orders/${initial.order_id}/events`, { token, signal: ac.signal }, (_e, d) => d.order && setOrder(d.order)).catch(() => {});
    return () => ac.abort();
  }, [initial.order_id, token]);

  const cancel = async () => {
    try {
      const r = await api<{ order: Order }>(`/api/orders/${order.order_id}/cancel`, { method: "POST", token, body: {} });
      setOrder(r.order);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const idx = STEPS.indexOf(order.status as (typeof STEPS)[number]);
  return (
    <div className="card order" aria-live="polite">
      <div className="card-head">
        <strong>{order.restaurant.name}</strong>
        <span className={`status ${order.status}`}>{STEP_LABEL[order.status]}</span>
      </div>
      <p className="muted">
        {order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} · {rupees(order.total)}
      </p>
      {order.status === "CANCELLED" ? (
        <p className="warn">This order was cancelled.</p>
      ) : (
        <>
          <ol className="steps">
            {STEPS.map((s, i) => (
              <li key={s} className={i < idx ? "done" : i === idx ? "now" : ""}>
                <span className="pip" aria-hidden />
                {STEP_LABEL[s]}
              </li>
            ))}
          </ol>
          <p className="muted">{order.status === "DELIVERED" ? "Delivered. Enjoy!" : `About ${order.minutes_remaining} min to go · ${order.order_id}`}</p>
        </>
      )}
      {order.can_cancel && <button className="ghost small" onClick={cancel}>Cancel order</button>}
      {err && <p className="form-error">{err}</p>}
    </div>
  );
}

export function Chat({ token, name, onCart }: { token: string; name: string; onCart: (c: any) => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [speak, setSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const convo = useRef<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const recog = useRef<any>(null);

  useEffect(() => {
    api<{ suggestions: string[] }>("/api/suggestions", { token }).then((r) => setSuggestions(r.suggestions)).catch(() => {});
  }, [token]);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect must not return one.
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs]);

  const patchLast = (fn: (m: Msg) => Msg) => setMsgs((all) => all.map((m, i) => (i === all.length - 1 ? fn(m) : m)));

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput("");
    setBusy(true);
    const id = crypto.randomUUID();
    setMsgs((all) => [...all, { id: id + "u", role: "user", text: message, tools: [] }, { id, role: "assistant", text: "", tools: [], streaming: true }]);
    let spoken = "";
    try {
      await sse("/api/chat", { token, body: { message, conversation_id: convo.current } }, (event, d) => {
        if (event === "conversation") convo.current = d.conversation_id;
        else if (event === "text") {
          spoken += d.delta;
          patchLast((m) => ({ ...m, text: m.text + d.delta }));
        } else if (event === "tool_call") patchLast((m) => ({ ...m, tools: [...m.tools, { id: d.id, name: d.name, args: d.args, by: d.by }] }));
        else if (event === "tool_result") patchLast((m) => ({ ...m, tools: m.tools.map((t) => (t.id === d.id ? { ...t, ok: d.ok, ms: d.ms, result: d.result } : t)) }));
        else if (event === "cart") onCart(d.cart);
        else if (event === "preview") patchLast((m) => ({ ...m, preview: d.preview }));
        else if (event === "order") patchLast((m) => ({ ...m, order: d.order }));
        else if (event === "error") patchLast((m) => ({ ...m, error: d.message }));
      });
    } catch (e: any) {
      patchLast((m) => ({ ...m, error: e.message }));
    } finally {
      patchLast((m) => ({ ...m, streaming: false }));
      setBusy(false);
      if (speak && spoken && "speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance(spoken.replace(/₹/g, "rupees "));
        u.lang = "en-IN";
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      }
    }
  };

  // Bonus: voice in (Web Speech API, where the browser has it).
  const SR = typeof window !== "undefined" ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) : null;
  const toggleMic = () => {
    if (!SR) return;
    if (listening) return recog.current?.stop();
    const r = new SR();
    r.lang = "en-IN";
    r.interimResults = false;
    r.onresult = (e: any) => send(e.results[0][0].transcript);
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    recog.current = r;
    setListening(true);
    r.start();
  };

  const lastId = msgs[msgs.length - 1]?.id;
  return (
    <section className="chat">
      <div className="thread">
        {!msgs.length && (
          <div className="empty">
            <h2>{name ? `Hi ${name.split(" ")[0]}, what` : "What"} are you hungry for?</h2>
            <p>Tell me in your own words. I'll show you the cart before anything is ordered.</p>
            <div className="chips">
              {suggestions.map((s) => (
                <button key={s} className="chip" onClick={() => send(s)}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) => (
          <article key={m.id} className={`msg ${m.role}`}>
            {m.role === "assistant" && <Trace tools={m.tools} />}
            {(m.text || m.streaming) && (
              <div className="bubble">
                {m.text}
                {m.streaming && <span className="caret" aria-hidden />}
              </div>
            )}
            {m.preview && <PreviewCard preview={m.preview} active={m.id === lastId && !busy && !m.order} onYes={() => send("Yes")} onChange={() => document.getElementById("composer")?.focus()} />}
            {m.order && <OrderCard initial={m.order} token={token} />}
            {m.error && <p className="form-error" role="alert">{m.error}</p>}
          </article>
        ))}
        <div ref={bottom} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        {SR && (
          <button type="button" className={listening ? "icon on" : "icon"} onClick={toggleMic} aria-label={listening ? "Stop listening" : "Speak your order"} title="Speak">🎙</button>
        )}
        <input id="composer" value={input} onChange={(e) => setInput(e.target.value)} placeholder={listening ? "Listening…" : "Order something spicy under ₹300…"} autoComplete="off" maxLength={2000} />
        {"speechSynthesis" in window && (
          <button type="button" className={speak ? "icon on" : "icon"} onClick={() => setSpeak(!speak)} aria-pressed={speak} aria-label="Read replies aloud" title="Read replies aloud">🔊</button>
        )}
        <button className="primary" disabled={busy || !input.trim()}>{busy ? "…" : "Send"}</button>
      </form>
    </section>
  );
}
