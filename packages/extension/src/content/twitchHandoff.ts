import { startDesktopAuthHandoff } from './desktopAuthHandoff.js';

/** On twitch.tv only the desktop sign-in handoff runs; nothing else touches the page. */
startDesktopAuthHandoff(window, document, { platform: 'twitch' });
