import { useEffect, useState } from "react";
import { api, mcpUrl } from "./api";
import type { User } from "./types";

const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];
const CITIES = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"];

export function Profile({ user, token, onClose, onSaved }: { user: User; token: string; onClose: () => void; onSaved: (u: User) => void }) {
  const [form, setForm] = useState({ name: user.name, diet: user.diet, allergens: user.allergens, budget: user.budget == null ? "" : String(user.budget), city: user.city, address: user.address });
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const r = await api<{ user: User }>("/api/me", { method: "PUT", token, body: { ...form, budget: form.budget === "" ? null : Number(form.budget) } });
      onSaved(r.user);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const toggle = (a: string) => setForm({ ...form, allergens: form.allergens.includes(a) ? form.allergens.filter((x) => x !== a) : [...form.allergens, a] });
  const snippet = JSON.stringify({ mcpServers: { twiggy: { url: mcpUrl(), headers: { Authorization: `Bearer ${showToken ? token : "<your token>"}` } } } }, null, 2);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal aria-label="Profile" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Your food profile</h2>
          <button className="icon" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <form onSubmit={save}>
          <div className="row">
            <label>
              Name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              Default budget (₹)
              <input type="number" min={1} placeholder="none" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <label>
              City
              <select value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })}>
                {!CITIES.includes(form.city) && <option value={form.city}>{form.city || "Choose…"}</option>}
                {CITIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>
              Diet
              <select value={form.diet} onChange={(e) => setForm({ ...form, diet: e.target.value as User["diet"] })}>
                <option value="veg">Vegetarian</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-veg</option>
              </select>
            </label>
          </div>
          <label>
            Delivery address
            <input value={form.address} placeholder="Flat, street, area" onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </label>
          <fieldset>
            <legend>Allergens to avoid</legend>
            <div className="chips">
              {ALLERGENS.map((a) => (
                <button type="button" key={a} className={form.allergens.includes(a) ? "chip on" : "chip"} aria-pressed={form.allergens.includes(a)} onClick={() => toggle(a)}>
                  {a.replace("_", " ")}
                </button>
              ))}
            </div>
          </fieldset>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary">{saved ? "Saved ✓" : "Save profile"}</button>
        </form>

        <section className="mcp-box">
          <h3>Use Twiggy from another assistant</h3>
          <p>Add this MCP server to Claude Desktop, Cursor or MCP Inspector. The token is your session: it orders as you, so keep it private.</p>
          <pre>{snippet}</pre>
          <div className="row">
            <button className="ghost" onClick={() => setShowToken(!showToken)}>{showToken ? "Hide token" : "Show token"}</button>
            <button className="ghost" onClick={() => navigator.clipboard?.writeText(JSON.stringify({ mcpServers: { twiggy: { url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } } } }, null, 2))}>Copy config</button>
          </div>
        </section>
      </div>
    </div>
  );
}
