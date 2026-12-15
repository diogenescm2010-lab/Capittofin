import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const infinitePayApiKey = Deno.env.get("INFINITEPAY_API_KEY");
  const configuredAppBaseUrl = Deno.env.get("APP_BASE_URL")?.replace(/\/+$/, "");
  const requestOrigin = request.headers.get("Origin")?.replace(/\/+$/, "");
  let appBaseUrl = configuredAppBaseUrl || requestOrigin || "";
  try {
    const parsedAppUrl = new URL(appBaseUrl);
    if (parsedAppUrl.protocol !== "https:" || parsedAppUrl.username || parsedAppUrl.password) {
      appBaseUrl = "";
    } else {
      appBaseUrl = parsedAppUrl.origin;
    }
  } catch {
    appBaseUrl = "";
  }

  const missingConfiguration = [
    !supabaseUrl && "SUPABASE_URL",
    !anonKey && "SUPABASE_ANON_KEY or SUPABASE_PUBLISHABLE_KEY",
    !serviceRoleKey && "SUPABASE_SERVICE_ROLE_KEY",
    !infinitePayApiKey && "INFINITEPAY_API_KEY",
    !appBaseUrl && "APP_BASE_URL or a valid HTTPS Origin",
  ].filter(Boolean);

  if (missingConfiguration.length > 0) {
    console.error(
      "Missing required checkout environment configuration:",
      missingConfiguration.join(", "),
    );
    return respond({ error: "O checkout ainda não está configurado no servidor." }, 503);
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return respond({ error: "Faça login novamente para continuar." }, 401);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return respond({ error: "Sua sessão expirou. Entre novamente e tente de novo." }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: access, error: accessError } = await adminClient
    .from("capittofin_access")
    .select("subscription_status, current_period_end")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (accessError) {
    console.error("Could not read CapittoFin access:", accessError.message);
    return respond({ error: "Não foi possível verificar o acesso da conta." }, 500);
  }
  if (!access) {
    return respond({ error: "O acesso desta conta ainda não foi inicializado." }, 409);
  }
  if (
    access.subscription_status === "active" &&
    (!access.current_period_end || Date.parse(access.current_period_end) > Date.now())
  ) {
    return respond({ error: "Esta conta já possui uma assinatura ativa." }, 409);
  }

  const now = new Date();
  const { data: pendingOrder, error: pendingError } = await adminClient
    .from("capittofin_payment_orders")
    .select("checkout_url")
    .eq("user_id", userData.user.id)
    .eq("status", "pending")
    .gt("valid_until", now.toISOString())
    .not("checkout_url", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (pendingError) {
    console.error("Could not find a pending checkout:", pendingError.message);
    return respond({ error: "Não foi possível verificar pagamentos pendentes." }, 500);
  }
  if (pendingOrder?.checkout_url) {
    return respond({ checkoutUrl: pendingOrder.checkout_url });
  }

  const orderNsu = `cf_${crypto.randomUUID()}`;
  const validUntil = new Date(Date.now() + 15 * 60 * 1000);
  const { error: insertError } = await adminClient
    .from("capittofin_payment_orders")
    .insert({
      order_nsu: orderNsu,
      user_id: userData.user.id,
      amount_cents: 1990,
      valid_until: validUntil.toISOString(),
    });

  if (insertError) {
    console.error("Could not create payment order:", insertError.message);
    return respond({ error: "Não foi possível iniciar o pagamento." }, 500);
  }

  let providerResponse: Response;
  try {
    providerResponse = await fetch("https://api.checkout.infinitepay.io/links", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": infinitePayApiKey,
      },
      body: JSON.stringify({
        handle: "capittofin",
        order_nsu: orderNsu,
        redirect_url: `${appBaseUrl}/?payment=return`,
        webhook: {
          url: `${supabaseUrl}/functions/v1/infinitepay-webhook`,
          events: ["paid"],
        },
        items: [{
          quantity: 1,
          price: 1990,
          description: "Assinatura mensal CapittoFin",
        }],
        options: {
          single_payment: true,
          valid_until: validUntil.toISOString(),
          payment_methods_enabled: ["credit_card", "pix"],
        },
      }),
    });
  } catch (error) {
    console.error("InfinitePay checkout request failed:", error);
    const { error: updateError } = await adminClient
      .from("capittofin_payment_orders")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("order_nsu", orderNsu);
    if (updateError) {
      console.error("Could not mark failed checkout order:", updateError.message);
    }
    return respond({ error: "Não foi possível conectar à InfinitePay. Tente novamente." }, 502);
  }

  const providerText = await providerResponse.text();
  let receivedProviderData: unknown;
  try {
    receivedProviderData = JSON.parse(providerText);
  } catch {
    console.error("InfinitePay returned a non-JSON checkout response.");
    const { error: updateError } = await adminClient
      .from("capittofin_payment_orders")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("order_nsu", orderNsu);
    if (updateError) {
      console.error("Could not mark invalid checkout response:", updateError.message);
    }
    return respond({ error: "A InfinitePay retornou uma resposta inesperada." }, 502);
  }
  if (!receivedProviderData || typeof receivedProviderData !== "object") {
    console.error("InfinitePay returned an invalid checkout response.");
    return respond({ error: "A InfinitePay retornou uma resposta inesperada." }, 502);
  }
  const providerData = receivedProviderData as Record<string, unknown>;

  const checkoutUrl = typeof providerData.url === "string"
    ? providerData.url
    : typeof providerData.checkout_url === "string"
      ? providerData.checkout_url
      : "";
  let isSecureCheckout = false;
  try {
    const parsedUrl = new URL(checkoutUrl);
    isSecureCheckout = parsedUrl.protocol === "https:" &&
      (parsedUrl.hostname === "infinitepay.io" || parsedUrl.hostname.endsWith(".infinitepay.io"));
  } catch {
    isSecureCheckout = false;
  }

  if (!providerResponse.ok || !isSecureCheckout) {
    const providerError = typeof providerData.error === "string"
      ? providerData.error
      : typeof providerData.message === "string"
        ? providerData.message
        : "Unknown provider error";
    console.error(
      "InfinitePay did not create a valid checkout. HTTP status:",
      providerResponse.status,
      providerError,
    );
    const { error: updateError } = await adminClient
      .from("capittofin_payment_orders")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("order_nsu", orderNsu);
    if (updateError) {
      console.error("Could not mark rejected checkout order:", updateError.message);
    }
    return respond({ error: "A InfinitePay não conseguiu gerar o checkout. Tente novamente." }, 502);
  }

  const { error: checkoutUpdateError } = await adminClient
    .from("capittofin_payment_orders")
    .update({ checkout_url: checkoutUrl, updated_at: new Date().toISOString() })
    .eq("order_nsu", orderNsu);

  if (checkoutUpdateError) {
    console.error("Could not save InfinitePay checkout URL:", checkoutUpdateError.message);
    const { error: updateError } = await adminClient
      .from("capittofin_payment_orders")
      .update({ status: "failed", updated_at: new Date().toISOString() })
      .eq("order_nsu", orderNsu);
    if (updateError) {
      console.error("Could not mark unsaved checkout order:", updateError.message);
    }
    return respond({ error: "O link foi criado, mas não foi possível salvar o pedido. Tente novamente." }, 500);
  }

  return respond({ checkoutUrl });
});
