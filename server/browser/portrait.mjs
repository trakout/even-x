// Camofox's generated fingerprint fixes window dimensions. Juggler waits
// forever when setViewportSize asks for a different size (camoufox#666).
// Use real window dimensions on our fixed portrait VNC display instead.
export function register(_app, { events }) {
  events.on('browser:launching', ({ options }) => {
    const keys = Object.keys(options.env).filter(key => /^CAMOU_CONFIG_\d+$/.test(key))
      .sort((a, b) => Number(a.split('_').at(-1)) - Number(b.split('_').at(-1)));
    const config = JSON.parse(keys.map(key => options.env[key]).join(''));
    for (const key of ['window.outerWidth', 'window.outerHeight', 'window.innerWidth', 'window.innerHeight', 'document.body.clientWidth', 'document.body.clientHeight']) {
      delete config[key];
    }
    for (const key of keys) delete options.env[key];
    options.env.CAMOU_CONFIG_1 = JSON.stringify(config);
    options.args = [...(options.args || []), '--width=412', '--height=732'];
  });
}
