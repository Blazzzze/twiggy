export interface User {
  id: string;
  email: string | null;
  name: string;
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  budget: number | null;
  city: string;
  address: string;
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
}

export interface Cart {
  restaurant: { restaurant_id: string; name: string; cuisine: string; is_open: boolean } | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_min: number | null;
  deliver_to: string;
  budget: { profile_budget: number | null; over_profile_budget: boolean; high_value_threshold: number; above_high_value_threshold: boolean };
  warnings: string[];
}

export interface Preview {
  confirmation_id: string;
  expires_at: string;
  requires_reconfirmation: boolean;
  reconfirmation_reasons: string[];
  order_preview: Cart;
}

export interface Order {
  order_id: string;
  status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  restaurant: { restaurant_id: string; name: string };
  items: CartItem[];
  total: number;
  eta_min: number;
  minutes_remaining: number;
  deliver_to: string;
  can_cancel: boolean;
  timeline: Array<{ status: string; at: string; reached: boolean }>;
}

export interface ToolTrace {
  id: string;
  name: string;
  args: unknown;
  by: "model" | "runtime";
  ok?: boolean;
  ms?: number;
  result?: unknown;
}

export interface Msg {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: ToolTrace[];
  preview?: Preview;
  order?: Order;
  error?: string;
  streaming?: boolean;
}
