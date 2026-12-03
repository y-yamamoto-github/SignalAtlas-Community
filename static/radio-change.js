(() => {
  "use strict";

  function uniqueReadings(networks) {
    const readings = new Map();
    networks.forEach((network, index) => {
      if (network.absent) return;
      const mac = window.AtlasStore.normalizeBSSID(network.bssid);
      if (!mac || (parseInt(mac.slice(0, 2), 16) & 1)) return;
      // Keep duplicates ambiguous even if one of their RSSI values is missing.
      readings.set(mac, readings.has(mac) ? null : { network, index });
    });
    return readings;
  }

  function validRssi(value) {
    return Number.isInteger(value) && value >= -127 && value < 0;
  }

  // The panel supplies consecutive successful scans from its current project and place.
  function compare(previous, current) {
    const networks = current?.networks || [];
    const changes = Array(networks.length).fill(null);
    if (!Array.isArray(previous?.networks) || !current ||
        window.AtlasStore.scanPlaceKey(previous.place) !== window.AtlasStore.scanPlaceKey(current.place) ||
        !(Date.parse(current.scannedAt) > Date.parse(previous.scannedAt))) return changes;

    const before = uniqueReadings(previous.networks);
    for (const [mac, reading] of uniqueReadings(networks)) {
      const prior = before.get(mac)?.network;
      if (!reading || !prior) continue;
      const { network, index } = reading;
      if (network.band && network.band === prior.band && validRssi(network.rssi) && validRssi(prior.rssi)) {
        changes[index] = network.rssi - prior.rssi;
      }
    }
    return changes;
  }

  function format(change) {
    if (!Number.isFinite(change)) return "比較不可";
    if (change < 0) return "−" + Math.abs(change) + " dB";
    return (change > 0 ? "+" : "") + change + " dB";
  }

  window.AtlasRadioChange = Object.freeze({ compare, format });
})();
