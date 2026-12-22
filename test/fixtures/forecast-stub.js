// The two answers of `playbackReadiness` that carry no forecast, field for field as the proxy makes them
// (proxy `services/server/forecast-stub.js`, `stub`): no `operations`, every figure null.
function stub(reason) {
  return { version: 1, ready: false, delaySeconds: null, bufferedSeconds: null, reserveSeconds: null,
    neededSeconds: null, reason, preparedSegments: null, bufferedAtStartSeconds: null, subtitles: null };
}

export const forecastRunning = () => stub("forecast-running");
export const viewerNotWaiting = () => stub("viewer-not-waiting");
