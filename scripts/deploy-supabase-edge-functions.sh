#!/usr/bin/env bash
set -euo pipefail

PROJECT_REF="evinazsokefuaxxgrmob"
SUPABASE_URL="https://${PROJECT_REF}.supabase.co"

# Domain functions only (payment/Razorpay functions are deployed separately and only on request: INCLUDE_PAYMENT=true).
FUNCTIONS=(
  new-admin-verification
  new-stock-availability
  new-notebook-tools
  new-customer-returns
  new-customer-orders
  new-supplier-hub
  new-procurement
  new-business-chat
)
PAYMENT_FUNCTIONS=(create-payment-order verify-payment check-payment-status new-b2b-payments)

echo "================================================================"
echo "PicklePro — Deploying domain Supabase Edge Functions (Supabase-Only)"
echo "Target Project Ref: ${PROJECT_REF}"
echo "================================================================"

if command -v supabase >/dev/null 2>&1; then
  SB_CMD=(supabase)
else
  echo "Global supabase CLI not found; using npx --yes supabase@2.108.0..."
  SB_CMD=(npx --yes supabase@2.108.0)
fi

if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "Checking Supabase CLI login session..."
  if ! "${SB_CMD[@]}" projects list >/dev/null 2>&1; then
    echo "Not authenticated yet. Opening Supabase login..."
    "${SB_CMD[@]}" login
  fi
fi

for fn in "${FUNCTIONS[@]}"; do
  echo ""
  echo "--> Deploying ${fn} (with _shared dependencies)..."
  "${SB_CMD[@]}" functions deploy "${fn}" --project-ref "${PROJECT_REF}" --yes
done

if [ "${INCLUDE_PAYMENT:-false}" = "true" ]; then
  for fn in "${PAYMENT_FUNCTIONS[@]}"; do
    "${SB_CMD[@]}" functions deploy "${fn}" --project-ref "${PROJECT_REF}" --yes
  done
  # Signature-authenticated webhook: must not require a Supabase JWT (live verify_jwt=false).
  "${SB_CMD[@]}" functions deploy new-razorpay-webhook --project-ref "${PROJECT_REF}" --no-verify-jwt --yes
fi

echo ""
echo "================================================================"
echo "Verifying deployed functions in Supabase Cloud (${PROJECT_REF})..."
echo "================================================================"
"${SB_CMD[@]}" functions list --project-ref "${PROJECT_REF}"

echo ""
echo "Running CORS OPTIONS health probe against ${SUPABASE_URL}/functions/v1/*:"
for fn in "${FUNCTIONS[@]}"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -X OPTIONS "${SUPABASE_URL}/functions/v1/${fn}" --max-time 10 || echo "ERR")
  echo "  ${fn}: HTTP ${code}"
done
