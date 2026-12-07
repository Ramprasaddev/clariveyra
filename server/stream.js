export async function readCompletionStream(body, onDelta) {
  if (!body) throw Error('The provider opened an empty stream.');
  let pending = '';
  let content = '';
  let finishReason;
  let usage;
  let done = false;
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const value = line.slice(5).trim();
      if (value === '[DONE]') {
        done = true;
        break;
      }
      const event = JSON.parse(value);
      if (event.error) throw Error('Provider stream failed.');
      const choice = event.choices?.[0];
      usage = event.usage ?? event.x_groq?.usage ?? usage;
      finishReason = choice?.finish_reason ?? finishReason;
      const text = choice?.delta?.content;
      if (typeof text === 'string' && text) {
        content += text;
        onDelta(text);
      }
    }
    if (done) break;
  }
  if (!done && !finishReason) throw Error('Provider stream ended before completion.');
  return { choice: { message: { content }, finish_reason: finishReason }, usage };
}
