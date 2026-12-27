import { useState } from "react";
import { api } from "./api";
import type { User } from "./types";

const DEMOS = [
  { label: "Vegetarian, peanut allergy · Bengaluru", profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 } },
  { label: "Jain, gluten free · Mumbai", profile: { diet: "jain", allergens: ["gluten"], city: "Mumbai", budget: 400 } },
  { label: "Non-veg, shellfish allergy · Chennai", profile: { diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 600 } },
];

export function Auth({ onAuth }: { onAuth: (token: string, user: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [form, setForm] = useState({ email: "", password: "", name: "", city: "Bengaluru", diet: "veg" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = mode === "login" ? { email: form.email, password: form.password } : form;
      const r = await api<{ token: string; user: User }>(`/api/auth/${mode}`, { body });
      onAuth(r.token, r.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const demo = async (profile: object) => {
    setBusy(true);
    setError("");
    try {
      const { token } = await api<{ token: string }>("/api/eval/token", { body: profile });
      const { user } = await api<{ user: User }>("/api/me", { token });
      onAuth(token, user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <main className="auth">
      <section className="auth-pitch">
        <div className="brand big">
          <span className="logo" aria-hidden />
          Twiggy <em>Genie</em>
        </div>
        <h1>Say what you feel like eating. Genie handles the rest.</h1>
        <p>
          "Something spicy under ₹300 that gets here in 30 minutes, no peanuts." Genie searches, respects your diet and allergies, shows you the cart, and only orders when you say yes.
        </p>
        <ul>
          <li>Works in this chat and from any MCP assistant (Claude, Cursor, ChatGPT)</li>
          <li>Allergy, diet and budget rules are enforced by the server, not by the model</li>
          <li>Live order tracking right in the conversation</li>
        </ul>
      </section>

      <section className="auth-card">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={mode === "login"} onClick={() => setMode("login")}>Log in</button>
          <button role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>Sign up</button>
        </div>
        <form onSubmit={submit}>
          {mode === "signup" && (
            <label>
              Name
              <input value={form.name} onChange={set("name")} autoComplete="name" />
            </label>
          )}
          <label>
            Email
            <input type="email" required value={form.email} onChange={set("email")} autoComplete="email" />
          </label>
          <label>
            Password
            <input type="password" required minLength={8} value={form.password} onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} />
          </label>
          {mode === "signup" && (
            <div className="row">
              <label>
                City
                <select value={form.city} onChange={set("city")}>
                  {["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"].map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <label>
                Diet
                <select value={form.diet} onChange={set("diet")}>
                  <option value="veg">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-veg</option>
                </select>
              </label>
            </div>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{mode === "login" ? "Log in" : "Create account"}</button>
        </form>
        <div className="demo">
          <span>or try a ready-made profile</span>
          {DEMOS.map((d) => (
            <button key={d.label} className="ghost" disabled={busy} onClick={() => demo(d.profile)}>{d.label}</button>
          ))}
        </div>
      </section>
    </main>
  );
}
