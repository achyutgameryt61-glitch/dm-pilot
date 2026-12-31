export function buildAutomationReadiness({ account, settings }) {
  const connected = Boolean(account?.id);
  const pageReady = Boolean(account?.pageId && account?.pageAccessToken);
  const instructionsReady = Boolean(String(settings?.replyInstructions || '').trim());
  return {
    automationEnabled: false,
    canEnable: false,
    summary: 'Automated sending is deliberately locked in this preview until the complete message pipeline is verified.',
    checks: [
      { key: 'account', label: 'Instagram account connection', ready: connected, detail: connected ? 'An Instagram account is selected for this session.' : 'Connect and select an Instagram account.' },
      { key: 'page', label: 'Linked Page messaging access', ready: pageReady, detail: pageReady ? 'A linked Page and encrypted Page token are stored.' : 'A linked Facebook Page with messaging access is still required.' },
      { key: 'instructions', label: 'AI reply instructions', ready: instructionsReady, detail: instructionsReady ? 'Custom reply instructions are saved.' : 'Add and save the reply style in Settings.' },
      { key: 'worker', label: 'Background worker and live-send verification', ready: false, detail: 'Not approved for activation. Worker deployment and end-to-end message tests are still outstanding.' }
    ]
  };
}
