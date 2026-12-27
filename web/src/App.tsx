import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Auth } from "./Auth";
import { Chat } from "./Chat";
import { Profile } from "./Profile";
import type { Cart, User } from "./types";

const rupees = (n: number) => "₹" + n.toLocaleString("en-IN");
const DIET: Record<string, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };

function CartPanel({ cart, token, onCart }: { cart: Cart | null; token: string; onCart: (c: Cart) => void }) {
  const change = async (dish_id: string, quantity: number) => {
    const r = await api<{ cart: Cart }>("/api/cart/items", { token, body: { dish_id, quantity, mode: "set" } }).catch(() => null);
    if (r) onCart(r.cart);
  };
  return (
    <aside className="cart" aria-label="Cart">
      <h2>Your cart</h2>
      {!cart?.items.length ? (
        <p className="muted">Empty for now. Ask Genie for something and it shows up here as it is added.</p>
      ) : (
        <>
          <p className="rest">
            {cart.restaurant?.name} <span className="muted">· {cart.restaurant?.cuisine}</span>
          </p>
          <ul className="lines">
            {cart.items.map((i) => (
              <li key={i.dish_id}>
                <span className={`veg ${i.veg_type}`} aria-label={i.veg_type} />
                <span className="grow">
                  {i.name}
                  <small>{rupees(i.unit_price)} each</small>
                </span>
                <span className="qty">
                  <button onClick={() => change(i.dish_id, i.quantity - 1)} aria-label={`One less ${i.name}`}>−</button>
                  {i.quantity}
                  <button onClick={() => change(i.dish_id, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
                </span>
              </li>
            ))}
          </ul>
          <div className="total">
            <span>Total</span>
            <strong>{rupees(cart.total)}</strong>
          </div>
          {cart.eta_min != null && <p className="muted">Arrives in about {cart.eta_min} min</p>}
          {cart.budget.over_profile_budget && cart.budget.profile_budget != null && <p className="warn">Above your {rupees(cart.budget.profile_budget)} budget</p>}
          {cart.budget.above_high_value_threshold && <p className="warn">Above {rupees(cart.budget.high_value_threshold)}: needs a second confirmation</p>}
          <p className="muted small">Changing the cart here cancels any preview; Genie will show a new one.</p>
        </>
      )}
    </aside>
  );
}

export function App() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem("twiggy_token");
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<User | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [chatKey, setChatKey] = useState(0);

  const signOut = useCallback(() => {
    if (token) api("/api/auth/logout", { token, body: {} }).catch(() => {});
    try {
      localStorage.removeItem("twiggy_token");
    } catch {}
    setToken(null);
    setUser(null);
    setCart(null);
  }, [token]);

  useEffect(() => {
    if (!token) return;
    api<{ user: User }>("/api/me", { token })
      .then((r) => setUser(r.user))
      .catch(() => signOut());
    api<{ cart: Cart }>("/api/cart", { token })
      .then((r) => setCart(r.cart))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (!token || !user) {
    return (
      <Auth
        onAuth={(t, u) => {
          try {
            localStorage.setItem("twiggy_token", t);
          } catch {}
          setToken(t);
          setUser(u);
        }}
      />
    );
  }

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden />
          Twiggy <em>Genie</em>
        </div>
        <button className="profile-pill" onClick={() => setProfileOpen(true)} title="Edit your food profile">
          <span>{user.city || "Set city"}</span>
          <span>{DIET[user.diet]}</span>
          {user.allergens.length > 0 && <span>No {user.allergens.map((a) => a.replace("_", " ")).join(", ")}</span>}
          {user.budget != null && <span>{rupees(user.budget)} budget</span>}
        </button>
        <div className="top-actions">
          <button className="ghost small" onClick={() => setChatKey((k) => k + 1)}>New chat</button>
          <button className="ghost small" onClick={signOut}>Log out</button>
        </div>
      </header>
      <div className="main">
        <Chat key={chatKey} token={token} name={user.name === "Eval user" ? "" : user.name} onCart={setCart} />
        <CartPanel cart={cart} token={token} onCart={setCart} />
      </div>
      {profileOpen && (
        <Profile
          user={user}
          token={token}
          onClose={() => setProfileOpen(false)}
          onSaved={(u) => {
            setUser(u);
            api<{ cart: Cart }>("/api/cart", { token }).then((r) => setCart(r.cart)).catch(() => {});
          }}
        />
      )}
    </div>
  );
}
