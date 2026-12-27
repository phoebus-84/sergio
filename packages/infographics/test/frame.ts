// One frame of an infographic as the markup its components return, without a
// browser: the contexts Remotion gives a component while it renders a frame.
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Internals} from 'remotion';
import {InfographicVideo} from '../src/InfographicVideo.js';
import {getDurationInFrames, type InfographicSpec} from '../src/schema.js';

export const markupAt = (spec: InfographicSpec, frame: number, component: typeof InfographicVideo = InfographicVideo): string => {
  const id = 'Infographic';
  const video = {id, durationInFrames: getDurationInFrames(spec), fps: spec.fps, width: spec.width, height: spec.height, defaultProps: {}, props: {}, defaultCodec: null, defaultOutName: null, defaultVideoImageFormat: null, defaultPixelFormat: null, defaultProResProfile: null, defaultSampleRate: null};
  const context = (value: unknown, of: unknown, children: ReactNode) => createElement((of as {Provider: React.FC<{value: unknown; children: ReactNode}>}).Provider, {value, children});
  const manager = {compositions: [{...video, component, nonce: [[0, 0]], folderName: null, parentFolderName: null, schema: null, calculateMetadata: null, stack: null}], folders: [], currentCompositionMetadata: null, canvasContent: {type: 'composition', compositionId: id}, onlyRenderComposition: null};
  return renderToStaticMarkup(
    context(true, Internals.CanUseRemotionHooks,
      context(manager, Internals.CompositionManager,
        context({[id]: {type: 'success', result: video}}, Internals.ResolveCompositionContext,
          context({frame: {[id]: frame}, playing: false, rootId: id, playbackRate: 1, setPlaybackRate: () => undefined, imperativePlaying: {current: false}, audioAndVideoTags: {current: []}}, Internals.TimelineContext,
            createElement(component, {spec}))))) as never,
  );
};
