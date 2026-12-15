# Capittofin

## InfinitePay checkout and automatic access

The app creates a one-time checkout for the signed-in user. InfinitePay sends a
webhook after payment, and the Supabase function verifies it with InfinitePay
before activating one month of access. The customer must pay again each month.

### Setup

1. In InfinitePay, open **Vendas > Checkout > Configurações**, enable
   **Checkout Integrado**, and create an API key.
2. Run the updated `supabase.sql` in the Supabase SQL Editor.
3. Store these Edge Function secrets in Supabase; never put the InfinitePay API
   key in browser code or commit it:
   - `INFINITEPAY_API_KEY`: the API key created in InfinitePay.
   - `APP_BASE_URL` (optional): the public CapittoFin URL, for example
     `https://capittofin.netlify.app`. When omitted, the function uses the
     HTTPS origin from the browser request.
4. From the repository root, link the Supabase project and deploy both
   functions:

   ```powershell
   supabase login
   supabase link --project-ref kfubvsqbqpfmkyzpoovu
   supabase functions deploy create-infinitepay-checkout
   supabase functions deploy infinitepay-webhook --no-verify-jwt
   ```

5. Push the app changes so Netlify deploys the updated checkout button.
6. Test with a new payment. A payment made through the old InfinitePay plan link
   does not send this integration's webhook and cannot be imported automatically;
   that already-paid account needs a one-time manual activation. Stop sharing the
   old plan link after switching, because its payments will not activate access.