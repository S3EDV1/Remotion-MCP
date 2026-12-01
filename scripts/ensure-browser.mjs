// Download the headless browser once, before the test files start. Each test file opens its own
// browser; when they all call ensureBrowser() at once on a cold machine they race for the same
// download and one of them reads a half-written zip. One download first removes the race.
import {ensureBrowser} from '@remotion/renderer';

await ensureBrowser();
console.log('browser ready');
