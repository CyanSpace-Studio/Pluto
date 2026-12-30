/**
 * REST API client for Pluto local server.
 */
async function req(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch {}
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  getSystemInfo: () => req('/api/system/info'),
  getPapers: () => req('/api/papers'),
  createPaper: (payload = {}) =>
    req('/api/papers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getPaper: paperId => req(`/api/papers/${encodeURIComponent(paperId)}`),
  importPaper: payload =>
    req('/api/papers/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Sections
  updateSection: (paperId, secId, patch) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/sections/${encodeURIComponent(secId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  getSectionHistory: (paperId, secId) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/sections/${encodeURIComponent(secId)}/history`),
  commitSection: (paperId, secId, message = '') =>
    req(`/api/papers/${encodeURIComponent(paperId)}/sections/${encodeURIComponent(secId)}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  checkoutSection: (paperId, secId, version) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/sections/${encodeURIComponent(secId)}/checkout`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),

  // Cards
  updateCard: (paperId, cardId, patch) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  createCard: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteCard: (paperId, cardId) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}`, {
      method: 'DELETE',
    }),
  getCardHistory: (paperId, cardId) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}/history`),
  commitCard: (paperId, cardId, message = '') =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  checkoutCard: (paperId, cardId, version) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}/checkout`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),
  revertCard: (paperId, cardId, version) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}/revert`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),
  translateCard: (paperId, cardId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/cards/${encodeURIComponent(cardId)}/translate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Tags
  mutateTags: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/tags`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Figures & Review
  updateFigure: (paperId, figureId, patch) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/figures/${encodeURIComponent(figureId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  saveReview: (paperId, review) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/review`, {
      method: 'PUT',
      body: JSON.stringify(review),
    }),

  // Materials
  getMaterials: paperId => req(`/api/papers/${encodeURIComponent(paperId)}/materials`),
  createMaterial: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/materials`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateMaterial: (paperId, matId, patch) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/materials/${encodeURIComponent(matId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteMaterial: (paperId, matId) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/materials/${encodeURIComponent(matId)}`, {
      method: 'DELETE',
    }),
  getMaterialHistory: (paperId, matId) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/materials/${encodeURIComponent(matId)}/history`),
  commitMaterial: (paperId, matId, message = '') =>
    req(`/api/papers/${encodeURIComponent(paperId)}/materials/${encodeURIComponent(matId)}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  checkoutMaterial: (paperId, matId, version) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/materials/${encodeURIComponent(matId)}/checkout`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),

  // Library + Reference Versioning
  getLibrary: () => req('/api/library'),
  saveLibrary: payload =>
    req('/api/library', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  importBibTeX: (rawBib, category) =>
    req('/api/library/import', {
      method: 'POST',
      body: JSON.stringify({ rawBib, category }),
    }),
  getRefHistory: key => req(`/api/library/${encodeURIComponent(key)}/history`),
  commitRef: (key, message = '') =>
    req(`/api/library/${encodeURIComponent(key)}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  checkoutRef: (key, version) =>
    req(`/api/library/${encodeURIComponent(key)}/checkout`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),

  // Git & AI
  getGitStatus: () => req('/api/git/status'),
  createSnapshot: message =>
    req('/api/git/snapshot', {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  getAiConfig: () => req('/api/ai/config'),
  saveAiConfig: cfg =>
    req('/api/ai/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  testAiConnection: () =>
    req('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  listAiClis: () => req('/api/ai/cli/list'),
  probeAiClis: (payload = {}) =>
    req('/api/ai/cli/probe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  startCliOAuth: (providerOrCliId, opts = {}) =>
    req('/api/ai/oauth/cli/start', {
      method: 'POST',
      body: JSON.stringify({ providerId: providerOrCliId, cliId: providerOrCliId, ...opts }),
    }),
  getCliOAuthStatus: sessionId =>
    req(`/api/ai/oauth/cli/status?sessionId=${encodeURIComponent(sessionId)}`),
  submitCliOAuthCode: (sessionId, code) =>
    req('/api/ai/oauth/cli/submit', {
      method: 'POST',
      body: JSON.stringify({ sessionId, code }),
    }),
  cancelCliOAuth: sessionId =>
    req('/api/ai/oauth/cli/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  logoutCliOAuth: cliId =>
    req('/api/ai/oauth/cli/logout', {
      method: 'POST',
      body: JSON.stringify({ cliId }),
    }),
  startPkceOAuth: payload =>
    req('/api/ai/oauth/pkce/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revokePkceOAuth: (providerId = '') =>
    req('/api/ai/oauth/pkce/revoke', {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    }),
  aiChat: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/ai/chat`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  aiFix: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/ai/fix`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Typeset (Overleaf-style md / word / latex -> md / docx / pdf)
  getTypeset: paperId => req(`/api/papers/${encodeURIComponent(paperId)}/typeset`),
  saveTypeset: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/typeset`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  compileTypeset: (paperId, payload) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/typeset/compile`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  parseTypesetDocx: (paperId, base64) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/typeset/parse-docx`, {
      method: 'POST',
      body: JSON.stringify({ base64 }),
    }),
  getTypesetHistory: paperId => req(`/api/papers/${encodeURIComponent(paperId)}/typeset/history`),
  commitTypeset: (paperId, message = '') =>
    req(`/api/papers/${encodeURIComponent(paperId)}/typeset/commit`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  checkoutTypeset: (paperId, version) =>
    req(`/api/papers/${encodeURIComponent(paperId)}/typeset/checkout`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),

  // Dev Agent (self-modification of Pluto app, persistent across restarts)
  getDevState: () => req('/api/dev/state'),
  getDevConfig: () => req('/api/dev/config'),
  saveDevConfig: cfg =>
    req('/api/dev/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  addDevAnnotation: payload =>
    req('/api/dev/annotations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDevAnnotation: (id, patch) =>
    req(`/api/dev/annotations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteDevAnnotation: id =>
    req(`/api/dev/annotations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearDevAnnotations: () =>
    req('/api/dev/annotations', {
      method: 'DELETE',
    }),
  clearDevHistory: () =>
    req('/api/dev/history', {
      method: 'DELETE',
    }),
  runDevTask: payload =>
    req('/api/dev/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getDevTask: id => req(`/api/dev/tasks/${encodeURIComponent(id)}`),
  cancelDevTask: id =>
    req(`/api/dev/tasks/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  rollbackDevTask: id =>
    req(`/api/dev/tasks/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  restartPlutoServer: () =>
    req('/api/dev/restart', {
      method: 'POST',
      body: JSON.stringify({ reason: 'manual' }),
    }),
};
