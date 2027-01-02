export function buildAutomationReadiness({ account, settings, worker, proof, now = Date.now() }) {
  const connected = Boolean(account?.id);
  const tokenExpiry = account?.tokenExpiresAt == null
    ? null
    : new Date(account.tokenExpiresAt).getTime();
  const tokenExpiryValid = tokenExpiry === null || (Number.isFinite(tokenExpiry) && tokenExpiry > now);
  const messagingReady = Boolean(account?.accessToken) && tokenExpiryValid;
  const messagingDetail = !account?.accessToken
    ? 'Reconnect the Instagram account to grant messaging access.'
    : !tokenExpiryValid
      ? Number.isFinite(tokenExpiry)
        ? 'The saved Instagram access token has expired. Reconnect the account before enabling automation.'
        : 'The saved Instagram token expiry could not be validated. Reconnect the account before enabling automation.'
      : 'A stored Instagram access token is available and has not expired.';
  const instructionsReady = Boolean(String(settings?.replyInstructions || '').trim());
  const webhookReady = Number(proof?.received || 0) > 0;
  const workerReady = Boolean(worker?.ready);
  const liveReplyReady = Number(proof?.confirmedReplies || 0) > 0;
  const checks = [
    { key: 'account', label: 'Instagram account connection', ready: connected, detail: connected ? 'An Instagram account is connected.' : 'Connect and select an Instagram account.' },
    { key: 'messaging', label: 'Instagram messaging access', ready: messagingReady, detail: messagingDetail },
    { key: 'instructions', label: 'AI reply instructions', ready: instructionsReady, detail: instructionsReady ? 'Custom reply instructions are saved.' : 'Add and save the reply style in Settings.' },
    { key: 'webhook', label: 'Incoming webhook delivery', ready: webhookReady, detail: webhookReady ? 'At least one incoming Instagram DM has been stored.' : 'A real incoming Instagram DM has not yet been recorded.' },
    { key: 'worker', label: 'Background worker heartbeat', ready: workerReady, detail: workerReady ? 'The background worker reported healthy within the last 45 seconds.' : 'The background worker has not reported a recent heartbeat.' },
    { key: 'live_reply', label: 'Confirmed Instagram reply', ready: liveReplyReady, detail: liveReplyReady ? 'At least one real Instagram reply was confirmed and recorded.' : 'A real reply has not yet been confirmed.' }
  ];
  const canEnable = checks.every((check) => check.ready);
  return {
    automationEnabled: Boolean(settings?.automationEnabled),
    canEnable,
    summary: settings?.automationEnabled
      ? 'Automatic replies are enabled. You can pause them at any time.'
      : canEnable
        ? 'All technical readiness checks passed. You can choose to enable automatic replies.'
        : 'Automatic replies remain locked until every technical readiness check passes.',
    checks
  };
}
