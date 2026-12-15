import { createClient } from "npm:@supabase/supabase-js@2";

type InfinitePayWebhook = {
  event?: string;
  order_nsu?: string;
  transaction_nsu?: string;
  invoice_slug?: string;
  slug?: string;
  amount?: number;
  capture_method?: string;
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function respond(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return respond({ error: "Method not allowed." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const infinitePayApiKey = Deno.env.get("INFINITEPAY_API_KEY");
  if (!supabaseUrl || !serviceRoleKey || !infinitePayApiKey) {
    console.error("Missing required webhook environment configuration.");
    return respond({ error: "Webhook configuration is incomplete." }, 500);
  }

  let receivedPayload: unknown;
  try {
    receivedPayload = await request.json();
  } catch {
    return respond({ error: "Invalid webhook payload." }, 400);
  }
  if (!receivedPayload || typeof receivedPayload !== "object" || Array.isArray(receivedPayload)) {
    return respond({ error: "Invalid webhook payload." }, 400);
  }
  const payload = receivedPayload as InfinitePayWebhook;

  if (payload.event && payload.event !== "paid") {
    return respond({ ignored: true });
  }

  const orderNsu = payload.order_nsu;
  const transactionNsu = payload.transaction_nsu;
  const invoiceSlug = payload.invoice_slug || payload.slug;
  if (
    typeof orderNsu !== "string" ||
    typeof transactionNsu !== "string" ||
    typeof invoiceSlug !== "string"
  ) {
    return respond({ error: "Webhook is missing payment identifiers." }, 400);
  }
  if (payload.amount !== undefined && typeof payload.amount !== "number") {
    return respond({ error: "Webhook amount is invalid." }, 400);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: order, error: orderError } = await adminClient
    .from("capittofin_payment_orders")
    .select("amount_cents, status")
    .eq("order_nsu", orderNsu)
    .maybeSingle();

  if (orderError) {
    console.error("Could not find payment order:", orderError.message);
    return respond({ error: "Could not verify payment order." }, 500);
  }
  if (!order) {
    console.warn("Ignoring InfinitePay webhook for unknown order.");
    return respond({ ignored: true });
  }
  if (order.status === "paid") {
    return respond({ processed: true });
  }
  if (order.status !== "pending") {
    return respond({ ignored: true });
  }

  let verificationResponse: Response;
  try {
    verificationResponse = await fetch("https://api.checkout.infinitepay.io/payment_check", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": infinitePayApiKey,
      },
      body: JSON.stringify({
        handle: "capittofin",
        order_nsu: orderNsu,
        transaction_nsu: transactionNsu,
        slug: invoiceSlug,
      }),
    });
  } catch (error) {
    console.error("InfinitePay payment verification request failed:", error);
    return respond({ error: "Could not verify payment with InfinitePay." }, 502);
  }

  let receivedVerification: unknown;
  try {
    receivedVerification = await verificationResponse.json();
  } catch {
    return respond({ error: "InfinitePay returned an invalid verification response." }, 502);
  }
  if (!receivedVerification || typeof receivedVerification !== "object") {
    return respond({ error: "InfinitePay returned an invalid verification response." }, 502);
  }
  const verification = receivedVerification as Record<string, unknown>;

  if (!verificationResponse.ok) {
    console.error("InfinitePay payment verification returned HTTP", verificationResponse.status);
    return respond({ error: "Could not verify payment with InfinitePay." }, 502);
  }
  if (verification.success !== true || verification.paid !== true) {
    return respond({ error: "Payment is not confirmed yet." }, 409);
  }
  if (verification.amount !== order.amount_cents) {
    console.error("InfinitePay payment amount does not match the stored order.");
    return respond({ error: "Payment amount does not match the order." }, 400);
  }
  if (payload.amount !== undefined && payload.amount !== order.amount_cents) {
    console.error("InfinitePay webhook amount does not match the stored order.");
    return respond({ error: "Webhook amount does not match the order." }, 400);
  }

  const { data: applied, error: applyError } = await adminClient.rpc("apply_capittofin_payment", {
    p_order_nsu: orderNsu,
    p_amount_cents: verification.amount,
    p_transaction_nsu: transactionNsu,
    p_invoice_slug: invoiceSlug,
    p_capture_method: String(verification.capture_method || payload.capture_method || "unknown"),
  });

  if (applyError) {
    console.error("Could not apply verified payment:", applyError.message);
    return respond({ error: "Could not activate subscription." }, 500);
  }
  if (applied !== true) {
    return respond({ error: "Payment did not match a valid pending order." }, 400);
  }

  return respond({ processed: true });
});
