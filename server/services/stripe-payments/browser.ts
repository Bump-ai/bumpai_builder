/** Generated for customer-owned sites. The payment proof stays in the original tab. */
export function stripeBrowserSource(origin: string, projectId: string) {
  return `const base = ${JSON.stringify(origin + "/api/app-payments/" + projectId)};
async function call(action, input) {
  const response = await fetch(base + "/" + action, {
    method: "POST", headers: { "Content-Type": "application/json" },
    credentials: "omit", cache: "no-store", body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Stripe Checkout is unavailable.");
  return result;
}
export async function beginCheckout(priceId, livePriceId) {
  // Reserve the browser tab in the user gesture, before the network request.
  const popup = window.open("about:blank", "_blank");
  if (popup) popup.opener = null;
  const orderId = crypto.randomUUID();
  const proof = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
  try {
    const result = await call("checkout", { orderId, proof, priceId, livePriceId });
    const url = new URL(result.url);
    if (url.origin !== "https://checkout.stripe.com") throw new Error("Invalid Checkout link.");
    let opened = false;
    if (popup && !popup.closed) {
      try { popup.location.replace(url.href); opened = true; }
      catch { popup.close(); } // Keep the safe user-activated fallback link.
    }
    return { orderId, proof, url: url.href, mode: result.mode, opened };
  } catch (error) {
    popup?.close();
    throw error;
  }
}
export function checkoutStatus({ orderId, proof }) {
  return call("status", { orderId, proof });
}
`;
}
