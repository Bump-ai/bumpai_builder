// Windows child.kill('SIGTERM') terminates immediately; Node never invokes the
// API's checkpoint/shutdown handlers. Managed children receive that request via
// IPC instead and retain the same handlers as Unix. The parent still enforces
// its bounded grace period with SIGKILL.
process.on('message', message => {
  if (message?.type !== 'bump-local-shutdown') return;
  if (process.listenerCount('SIGTERM') > 0) process.emit('SIGTERM');
  else process.exit(0);
});
