#!/bin/sh
# Starts Alertmanager. With ALERT_EMAIL_TO, ALERT_SMTP_USERNAME and ALERT_SMTP_PASSWORD set,
# alerts are emailed (default SMTP server: Gmail; Resend works too, see .env.alerts.example). Otherwise it runs with no destination,
# which is fine for local development but means nobody is told about outages.
set -eu
DIR=/etc/alertmanager

if [ -n "${ALERT_EMAIL_TO:-}" ] && [ -n "${ALERT_SMTP_USERNAME:-}" ] && [ -n "${ALERT_SMTP_PASSWORD:-}" ]; then
  # Gmail shows app passwords in groups of four; drop the spaces.
  printf '%s' "$ALERT_SMTP_PASSWORD" | tr -d ' ' > /tmp/alertmanager-smtp-password
  chmod 600 /tmp/alertmanager-smtp-password
  esc() { printf '%s' "$1" | sed 's/[\\&|]/\\&/g'; }
  sed -e "s|__ALERT_EMAIL_TO__|$(esc "$ALERT_EMAIL_TO")|g" \
      -e "s|__ALERT_SMTP_FROM__|$(esc "${ALERT_SMTP_FROM:-$ALERT_SMTP_USERNAME}")|g" \
      -e "s|__ALERT_SMTP_USERNAME__|$(esc "$ALERT_SMTP_USERNAME")|g" \
      -e "s|__ALERT_SMTP_HOST__|$(esc "${ALERT_SMTP_HOST:-smtp.gmail.com:587}")|g" \
      "$DIR/alertmanager.email.yml.tmpl" > /tmp/alertmanager.yml
  echo "alertmanager: alerts will be emailed"
  CONFIG=/tmp/alertmanager.yml
else
  echo "alertmanager: WARNING no ALERT_EMAIL_TO / ALERT_SMTP_* set; alerts go nowhere"
  CONFIG="$DIR/alertmanager.yml"
fi

exec /bin/alertmanager --config.file="$CONFIG" --storage.path=/alertmanager
