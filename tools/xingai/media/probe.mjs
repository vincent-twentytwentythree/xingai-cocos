/* global document, fetch, navigator, setTimeout */
import {
  effectKey,
  musicKey,
  WebMediaAssets,
} from '/compiled/adapters/xingai/media/assets.js';
import { WebAudioMixer } from '/compiled/adapters/xingai/media/audio.js';
import { playMovie } from '/compiled/adapters/xingai/media/movie.js';

function check(value, message) {
  if (!value) throw new Error(message);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const source = {
  async read(key) {
    const response = await fetch(`/fixture/${key}`);
    if (!response.ok) throw new Error(`missing fixture ${key}`);
    return new Uint8Array(await response.arrayBuffer());
  },
};
const mixer = new WebAudioMixer();
const button = document.querySelector('button');
const video = document.querySelector('video');
const variations = await (await fetch('/fixture/variants.json')).json();
const media = new WebMediaAssets(source, mixer.context, variations);
const report = {
  trustedGesture: false,
  movieFormats: {
    ogv: video.canPlayType('video/ogg; codecs="theora, vorbis"'),
    webm: video.canPlayType('video/webm; codecs="vp9, opus"'),
  },
};

try {
  await mixer.unlock();
  throw new Error('Audio unlocked before the gesture');
} catch (error) {
  check(error.code === 'gesture-required', error.message);
  report.blockedBeforeGesture = mixer.context.state === 'suspended';
  check(report.blockedBeforeGesture, 'Audio was already running');
}

button.addEventListener(
  'click',
  async (event) => {
    try {
      report.trustedGesture =
        event.isTrusted && navigator.userActivation.isActive;
      check(report.trustedGesture, 'Expected a trusted browser gesture');
      await mixer.unlock();
      check(
        effectKey(3, 'v') === 'audio/se/se_v_003.wav',
        'Voice numbering changed',
      );
      check(
        effectKey(3, 'e') === 'audio/se/se_e_03.wav',
        'Effect numbering changed',
      );
      check(
        effectKey(3, 'm') === 'audio/se/se_m_03.wav',
        'Effect numbering changed',
      );
      check(mixer.context.state === 'running', 'Audio context did not unlock');
      const music = await media.audioClip(musicKey(18));
      const effect = await media.audioClip(effectKey(15));
      const looping = mixer.playMusic(music);
      await delay(2 * music.value.duration * 1000);
      check(mixer.diagnostics().music, 'Music did not loop');
      const firstEffect = mixer.playEffect(effect);
      const secondEffect = mixer.playEffect(effect);
      check(mixer.diagnostics().effects === 2, 'Effects did not overlap');
      report.effects = await Promise.all([
        firstEffect.ended,
        secondEffect.ended,
      ]);
      check(
        report.effects.every((result) => result === 'completed'),
        'Effects did not complete',
      );
      const replacement = mixer.playMusic(music, false);
      check((await looping.ended) === 'stopped', 'The old track did not stop');
      check(
        (await replacement.ended) === 'completed',
        'Non-looping track did not complete',
      );
      const stopping = mixer.playEffect(effect, true);
      effect.release();
      check(
        (await stopping.ended) === 'stopped',
        'Releasing the clip did not stop playback',
      );
      report.interruption = true;
      report.musicLooped = true;

      const font = await media.font(
        'fonts/sample.otf',
        'MediaTest',
        'fonts/OFL.txt',
      );
      check(document.fonts.has(font.value.face), 'Font was not registered');
      check(
        font.value.notice.includes('SIL OPEN FONT LICENSE'),
        'Font notice absent',
      );
      check(
        document.fonts.check('20px MediaTest', '繁體简体'),
        'Mixed text font unavailable',
      );
      const image = await media.texture('gfx/sample.png');
      check(
        image.value.width === 96 && image.value.height === 64,
        'Texture did not decode',
      );

      report.movies = [];
      for (const [name, result] of [
        ['first', 'completed'],
        ['second', 'skipped'],
        ['third', 'cancelled'],
      ]) {
        const movie = await media.movie(`video/${name}.mkv`, video);
        const metadata = new Promise((resolve) =>
          video.addEventListener(
            'loadeddata',
            () =>
              resolve({
                width: video.videoWidth,
                height: video.videoHeight,
                duration: video.duration,
              }),
            { once: true },
          ),
        );
        const play = playMovie(movie, video);
        const details = await Promise.race([
          metadata,
          play.finished.then(() => null),
        ]);
        check(
          details?.width === 96 && details?.height === 64,
          `Missing decoded frame for ${name}`,
        );
        check(
          (await play.finished) === 'completed',
          `Movie did not complete: ${name}`,
        );
        let outcome = 'completed';
        if (result !== 'completed') {
          const interrupted = playMovie(movie, video);
          if (result === 'skipped') interrupted.skip();
          if (result === 'cancelled') movie.release();
          outcome = await interrupted.finished;
        }
        check(
          outcome === result,
          `Unexpected playback result for ${name}: ${outcome}`,
        );
        check(
          !video.hasAttribute('src'),
          'Video element still holds the movie',
        );
        movie.release();
        report.movies.push({ name, completed: true, outcome, ...details });
      }

      report.font = 'mixed Traditional and Simplified';
      report.texture = [image.value.width, image.value.height];
      let resolveRead;
      const stalled = new WebMediaAssets(
        {
          read: () =>
            new Promise((resolve) => {
              resolveRead = resolve;
            }),
        },
        mixer.context,
      );
      const late = stalled.audioClip(effectKey(15));
      stalled.close();
      resolveRead(new Uint8Array());
      await late.then(
        () => {
          throw new Error('Closed stage accepted a delayed clip');
        },
        (error) => {
          check(
            error.code === 'stage-closed',
            'Wrong failure for closed stage',
          );
        },
      );
      const active = mixer.playMusic(music);
      const face = font.value.face;
      media.close();
      check(
        (await active.ended) === 'stopped',
        'Closing stage left audio active',
      );
      check(!document.fonts.has(face), 'Stage retained font registration');
      await mixer.close();
      globalThis.mediaResult = { status: 'ok', ...report };
    } catch (error) {
      globalThis.mediaResult = { status: 'failed', reason: error.stack };
    }
  },
  { once: true },
);

globalThis.mediaReady = true;
