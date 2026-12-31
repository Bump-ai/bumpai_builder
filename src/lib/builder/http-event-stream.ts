const MAX_BUFFER_LENGTH = 4 * 1024 * 1024;

/** Decode SSE frames across arbitrary fetch stream chunk boundaries. */
export class BuilderEventStreamDecoder {
  private buffer = "";

  push(chunk: string): string[] {
    this.buffer = (this.buffer + chunk).replace(/\r\n/g, "\n");
    if (this.buffer.length > MAX_BUFFER_LENGTH) throw new Error("Builder event frame is too large.");
    const events: string[] = [];
    let boundary = this.buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      const data = frame.split("\n").filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6)).join("\n");
      if (data) events.push(data);
      boundary = this.buffer.indexOf("\n\n");
    }
    return events;
  }
}
