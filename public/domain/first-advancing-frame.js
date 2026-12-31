import { OPENING_MAX_INTERVALS_PER_RECORD } from "@torrent-tv/contract/envelope.js";

const finite = Number.isFinite;
const keys = ["video", "audio", "metadata", "report", "gate", "holds"];

function validAction(action) {
  return typeof action?.id === "string" && action.id.length > 0 &&
    Number.isSafeInteger(action.revision) && action.revision >= 0 &&
    finite(action.startedAt) && (action.kind === "open" ||
      (action.kind === "seek" && finite(action.targetSeconds)));
}

export function sameFrameScope(action, scope) {
  return action != null && scope != null && action.id === scope.id && action.revision === scope.revision;
}

function readFact(action, now, fact, key, serial = false) {
  const unknown = reason => ({ reason: reason || `${key}-fact-unavailable` });
  if (!sameFrameScope(action, fact?.scope)) return unknown();
  if (fact.state === "unknown") return unknown(fact.reason);
  if (fact.state === "not-required" && key !== "video" && key !== "metadata") {
    return { earliest: now, latest: now, exact: true };
  }
  if (fact.state === "done" && finite(fact.at) && fact.at <= now && fact.at >= action.startedAt) {
    return { earliest: now, latest: now, exact: true };
  }
  const service = serial && fact.state === "service";
  if (!service && fact.state !== "forecast") return unknown();
  const earliest = service ? fact.earliestMs : fact.earliestAt;
  const latest = service ? fact.latestMs : fact.latestAt;
  const exact = fact.evidence?.kind === "exact";
  if (!finite(earliest) || !finite(latest) || latest < earliest || earliest < (service ? 0 : now) ||
      typeof fact.evidence?.source !== "string" || !fact.evidence.source.trim() ||
      (exact ? earliest !== latest : fact.evidence?.kind !== "bounded")) return unknown();
  return { earliest, latest, exact, service };
}

/** Join absolute owner completion marks, followed by any real serial service. */
export function forecastFirstAdvancingFrame({ action, now, required, permission, presentation }) {
  const result = { state: "unknown", earliestAt: null, latestAt: null, pointMs: null,
    reason: null, releaseEarliestAt: null, releaseLatestAt: null };
  if (!validAction(action) || !finite(now) || now < action.startedAt) {
    return { ...result, reason: "action-unavailable" };
  }
  let earliest = now;
  let latest = now;
  let exact = true;
  let reason = null;
  const join = fact => {
    if (fact.reason) {
      reason ??= fact.reason;
      return;
    }
    earliest = fact.service ? earliest + fact.earliest : Math.max(earliest, fact.earliest);
    latest = fact.service ? latest + fact.latest : Math.max(latest, fact.latest);
    exact &&= fact.exact;
  };
  for (const key of keys) join(readFact(action, now, required?.[key], key));
  if (!reason) {
    result.releaseEarliestAt = earliest;
    result.releaseLatestAt = latest;
  }
  if (sameFrameScope(action, permission?.scope) && permission.state === "external") {
    return { ...result, state: "external", reason: permission.reason || "play-permission-unavailable" };
  }
  join(readFact(action, now, permission, "permission", true));
  // An empirical playing-to-frame service is supported only after the join.
  // Its outcomes are measured from one original playing mark, not from each
  // later observation. No independently guessed predecessor is added to it.
  if (!reason && sameFrameScope(action, presentation?.scope) &&
      presentation?.state === "empirical" && earliest === now && latest === now && exact) {
    const { startedAt, durationsMs } = presentation;
    if (!finite(startedAt) || startedAt < action.startedAt || startedAt > now ||
        !Array.isArray(durationsMs) || durationsMs.length === 0 ||
        durationsMs.some(duration => !finite(duration) || duration < 0)) {
      return { ...result, reason: "decode-presentation-service-unavailable" };
    }
    const durations = [...durationsMs].sort((a, b) => a - b);
    const earliestAt = startedAt + durations[0];
    const latestAt = startedAt + durations.at(-1);
    // Relative-loss weighted median: one observed outcome has equal empirical
    // probability, and relative error weighs it by 1/duration. Scaling by the
    // shortest positive duration avoids overflow in the inverse.
    let pointAt = null;
    if (durations[0] > 0) {
      const weights = durations.map(duration => durations[0] / duration);
      const half = weights.reduce((sum, weight) => sum + weight, 0) / 2;
      let sum = 0;
      const median = durations.find((_duration, index) => (sum += weights[index]) >= half);
      pointAt = startedAt + median;
    }
    const support = { startedAt, samples: durations.length,
      immediateProbability: durations.filter(duration => duration === 0).length / durations.length,
      minimumMs: durations[0], maximumMs: durations.at(-1) };
    if (!finite(earliestAt) || !finite(latestAt) || latestAt <= now ||
        (pointAt !== null && (!finite(pointAt) || pointAt <= now))) {
      return { ...result, reason: "decode-presentation-forecast-expired", support, pointAt: null };
    }
    return { ...result, state: "forecast", earliestAt: Math.max(now, earliestAt), latestAt,
      pointMs: pointAt === null ? null : pointAt - now, pointAt, support };
  }
  join(readFact(action, now, presentation, "presentation", true));
  if (reason) return { ...result, reason };
  return { ...result, state: "forecast", earliestAt: earliest, latestAt: latest,
    pointMs: exact && earliest === latest ? earliest - now : null };
}

export function coversFrame(ranges, mediaTime) {
  return Array.isArray(ranges) && ranges.some(({ start, end }) =>
    finite(start) && finite(end) && start <= mediaTime && mediaTime < end);
}

/** Copy a bounded prefix. Coverage for the frame itself is evaluated on the complete ranges. */
export function observationRanges(ranges) {
  return ranges?.slice(0, OPENING_MAX_INTERVALS_PER_RECORD).flatMap(({ start, end }) =>
    finite(start) && finite(end) && start >= 0 && end > start ? [[start, end]] : []);
}

/** One revision and one canonical observation; confirmation never moves its mark. */
export function observeFirstAdvancingFrame({ action, audioDecodedBaseline, onObservation, onComplete }) {
  let baseline = finite(audioDecodedBaseline) && audioDecodedBaseline >= 0 ? audioDecodedBaseline : null;
  let lastCount = baseline;
  let previous = null;
  let pausedTarget = null;
  let cancelled = !validAction(action);
  const interrupt = () => { previous = null; pausedTarget = null; };
  return {
    interrupt,
    cancel() { cancelled = true; interrupt(); },
    frame(sample) {
      if (cancelled || !sameFrameScope(action, sample?.scope) || !finite(sample.at) ||
          sample.at < action.startedAt || !finite(sample.mediaTime) ||
          !finite(sample.presentedFrames) || sample.presentedFrames <= 0) return null;
      const count = sample.audioDecodedBytes;
      if (finite(count) && count >= 0) {
        if (baseline === null || (lastCount !== null && count < lastCount)) {
          baseline = count;
          interrupt();
        }
        lastCount = count;
      }
      const picture = coversFrame(sample.videoRanges, sample.mediaTime);
      const audioCovered = sample.audioRequirement === "required" && coversFrame(sample.audioRanges, sample.mediaTime);
      const audio = sample.audioRequirement === "absent" ||
        (audioCovered &&
          baseline !== null && finite(count) && count > baseline);
      const reason = sample.paused ? "paused" : sample.seeking ? "seeking" : sample.held ? "held" :
        !picture ? "video-uncovered" : !audio ? "audio-unproved" : null;
      const evidence = onObservation ? {
        mediaTime: sample.mediaTime, presentedFrames: sample.presentedFrames, audioDecodedBytes: count,
        audioBaseline: baseline, audioDelta: baseline !== null && finite(count) ? count - baseline : null,
        audioRequirement: sample.audioRequirement, paused: sample.paused, seeking: sample.seeking,
        rangeCount: sample.videoRanges?.length, audioRangeCount: sample.audioRanges?.length,
        videoCovered: picture, audioCovered: sample.audioRequirement === "required" ? audioCovered : undefined,
        selectedAudioTrack: sample.selectedAudioTrack, holds: sample.holds,
        ranges: observationRanges(sample.videoRanges), audioRanges: observationRanges(sample.audioRanges), reason
      } : null;
      onObservation?.("callback", evidence, sample.at);
      if (reason) {
        interrupt();
        if (sample.paused && !sample.seeking && !sample.held && picture &&
            action.kind === "seek") pausedTarget = sample;
        return null;
      }
      const advances = prior => prior && sample.at >= prior.at &&
        sample.presentedFrames > prior.presentedFrames && sample.mediaTime > prior.mediaTime;
      const canonical = advances(previous) ? previous : advances(pausedTarget) ? sample : null;
      if (canonical) {
        if (canonical === sample) onObservation?.("candidate", { ...evidence, frameAt: sample.at }, sample.at);
        const result = { action, frameAt: canonical.at, confirmedAt: sample.at,
          elapsedMs: canonical.at - action.startedAt, mediaTime: canonical.mediaTime,
          presentedFrames: canonical.presentedFrames, audioRequired: canonical.audioRequirement === "required",
          audioReady: true };
        cancelled = true;
        onComplete?.(result);
        return result;
      }
      // A repeated callback is not advancing evidence, nor a new first candidate.
      if (!previous || sample.presentedFrames !== previous.presentedFrames) {
        previous = sample;
        onObservation?.("candidate", { ...evidence, frameAt: sample.at }, sample.at);
      }
      pausedTarget = null;
      return null;
    }
  };
}
