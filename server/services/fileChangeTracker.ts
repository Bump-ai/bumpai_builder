/** Tool intent appears before execution. Invalidate source only after its result. */
export class FileChangeTracker {
  private pending = new Map<string, string>();

  track(calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>) {
    for (const call of calls) {
      if (!call.id || !/(?:create_?file|write_file|replace_?in_?file|append_to_file|delete_file|remove_file)/i.test(call.name || '')) continue;
      const path = call.args?.filePath ?? call.args?.file_path ?? call.args?.path;
      if (typeof path === 'string' && path) this.pending.set(call.id, path);
    }
  }

  complete(id: string): string | undefined {
    const path = this.pending.get(id);
    this.pending.delete(id);
    // Even a failed tool can have partially written a file. Read current state.
    return path;
  }
}
