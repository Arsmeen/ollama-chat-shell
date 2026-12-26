module.exports = {
  description: 'Get the current local date and time of the user.',
  parameters: { type: 'object', properties: {} },
  run: () => new Date().toString()
};
