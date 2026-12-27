// Keeps the history small enough for num_ctx, so that room is left for tools and the reply.
const estimate = s => {
  const cyrillic = (s.match(/[\u0400-\u04FF]/g) || []).length;
  return Math.ceil(cyrillic / 2.2 + (s.length - cyrillic) / 3.5);      // rough tokens
};

function fit(history, other, cfg) {
  const ctx = Number(cfg.num_ctx) || 0;
  if (!ctx) return history;                     // unknown context size: history_max_chars alone applies
  const reply = Number(cfg.model_options?.num_predict) > 0 ? Number(cfg.model_options.num_predict) : 4000;
  // 16000: tool descriptions, skills and the results of tool calls made while answering
  const room = Math.max(ctx - reply - 16000 - estimate(other), Math.floor(ctx / 4));
  let text = history;
  for (let size = estimate(text); size > room && text; size = estimate(text)) {
    const from = Math.ceil(text.length * (1 - room / size));             // drop the oldest part
    const nl = text.indexOf('\n', from);
    text = nl < 0 ? '' : text.slice(nl + 1);
  }
  return text;
}
module.exports = { fit, estimate };
