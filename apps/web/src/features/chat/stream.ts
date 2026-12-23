import { streamEvent } from '@docmind/shared/ui';
export async function* readEvents(response: Response) {
  if (!response.body) throw new Error('The response stream is missing.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += value ?? '';
      buffer = buffer.replaceAll('\r\n', '\n');
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const lines = buffer.slice(0, cut).split('\n');
        buffer = buffer.slice(cut + 2);
        const event = lines
            .find((l) => l.startsWith('event:'))
            ?.slice(6)
            .trim(),
          json = lines
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
        if (event && json) yield streamEvent.parse({ event, data: JSON.parse(json) });
      }
      if (done) break;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
