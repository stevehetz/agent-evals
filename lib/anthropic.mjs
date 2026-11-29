// The Claude API for the judges (#5): one structured-output call per judgment. The only place
// the Anthropic SDK is used. The key is ANTHROPIC_API_KEY (.env.local, or the repo secret in
// Actions); it's server-side only, like the InvokeDB key.
import Anthropic from '@anthropic-ai/sdk';

export function anthropic() {
    if (!process.env.ANTHROPIC_API_KEY) {
        throw new Error('ANTHROPIC_API_KEY is not set (put it in .env.local)');
    }
    // The SDK retries 429s, 5xxs and dropped connections twice by itself
    return new Anthropic({ maxRetries: 3 });
}

/**
 * Asks `model` once, its answer held to `schema` (JSON outputs). Answers { answer, usage,
 * model }, { refused: true, usage, model, category } when the model declines, or
 * { unusable: '<why>', usage, model } for an answer cut off at max_tokens or not JSON (paid
 * for, so the caller records it rather than asking again). Throws only on an API error.
 */
export async function ask_json(client, { model, system, user, schema, effort = 'medium' }) {
    const res = await client.messages.create({
        model,
        max_tokens: 16000,
        system,
        messages: [{ role: 'user', content: user }],
        output_config: { effort, format: { type: 'json_schema', schema } }
    });
    if (res.stop_reason === 'refusal') {
        return {
            refused: true,
            usage: res.usage,
            model: res.model,
            category: res.stop_details?.category ?? null
        };
    }
    if (res.stop_reason === 'max_tokens') {
        return {
            unusable: `the answer was cut off at max_tokens (${res.usage.output_tokens} tokens)`,
            usage: res.usage,
            model: res.model
        };
    }
    const text = res.content
        .filter(b => b.type === 'text')
        .map(b => b.text)
        .join('');
    try {
        return { answer: JSON.parse(text), usage: res.usage, model: res.model };
    } catch (e) {
        return { unusable: `the answer wasn't JSON (${e.message})`, usage: res.usage, model: res.model };
    }
}
