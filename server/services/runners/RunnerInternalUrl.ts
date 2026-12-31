const DNS_LABEL = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;

export function runnerPrivateBaseUrl(namespace: string, revisionName: string | null | undefined): string {
  if (!DNS_LABEL.test(namespace) || !revisionName || !DNS_LABEL.test(revisionName)) {
    throw new Error('Runner namespace and ready revision must be valid DNS labels');
  }
  return `http://${revisionName}-private.${namespace}.svc.cluster.local`;
}
