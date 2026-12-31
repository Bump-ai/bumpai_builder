function createTrafficGate(isPreviewReady) {
  if (typeof isPreviewReady !== 'function') throw new Error('Preview readiness callback is required');
  let allowed = false;
  return {
    isAllowed() {
      return allowed;
    },
    async setAllowed(requested) {
      if (typeof requested !== 'boolean') return { success: false, status: 400 };
      if (requested && !await isPreviewReady()) return { success: false, status: 409 };
      allowed = requested;
      return { success: true, status: 200, allowed };
    }
  };
}

module.exports = { createTrafficGate };
