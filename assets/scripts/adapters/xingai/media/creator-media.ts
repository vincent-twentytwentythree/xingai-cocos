import {
  ContentError,
  type ContentSource,
} from '../../../application/xingai/content';
import { creatorPackageAssets } from '../content/creator-content';
import { WebMediaAssets, type MovieVariant } from './assets';

const INDEX = 'xingai/webvideo/index';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function openCreatorMedia(generation: string) {
  let index: unknown;
  try {
    index = await creatorPackageAssets.loadJson(INDEX);
  } catch (cause) {
    throw new ContentError(
      'unavailable',
      INDEX,
      generation,
      'run python3 -m tools.xingai.web_video',
      cause,
    );
  }
  if (!record(index) || !record(index.variants)) {
    throw new ContentError(
      'invalid-index',
      INDEX,
      generation,
      'invalid movie variant index',
    );
  }
  if (index.generation !== generation) {
    throw new ContentError(
      'stale-generation',
      INDEX,
      generation,
      'regenerate the Web movie variants',
    );
  }
  const variants: Record<string, MovieVariant[]> = Object.create(null);
  const assets = new Map<string, string>();
  for (const [source, entries] of Object.entries(index.variants)) {
    const match = /^video\/([a-z0-9_-]+)\.ogv$/.exec(source);
    if (
      !match ||
      match[0] !== source ||
      !Array.isArray(entries) ||
      entries.length !== 1
    ) {
      throw new ContentError(
        'invalid-index',
        source,
        generation,
        'invalid source movie mapping',
      );
    }
    const entry: unknown = entries[0];
    const key = `video/${match[1]}.webm`;
    if (
      !record(entry) ||
      entry.key !== key ||
      typeof entry.type !== 'string' ||
      !entry.type.startsWith('video/webm')
    ) {
      throw new ContentError(
        'invalid-index',
        source,
        generation,
        'invalid WebM movie variant',
      );
    }
    variants[source] = [{ key, type: entry.type }];
    assets.set(key, `xingai/webvideo/${match[1]}`);
  }
  return (content: ContentSource, audio: BaseAudioContext): WebMediaAssets =>
    new WebMediaAssets(
      {
        async read(key) {
          const path = assets.get(key);
          if (!path) return content.read(key);
          const asset = await creatorPackageAssets
            .loadBuffer(path)
            .catch((cause: unknown) => {
              throw new ContentError(
                'unavailable',
                key,
                generation,
                `missing Creator movie asset ${path}`,
                cause,
              );
            });
          try {
            return asset.bytes.slice();
          } finally {
            asset.release();
          }
        },
      },
      audio,
      variants,
    );
}
