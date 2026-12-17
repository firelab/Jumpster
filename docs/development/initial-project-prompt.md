Build a web app called Jumpster that I can run and test on localhost on Ubuntu. It’s for smokejumpers, especially spotters and ground personnel who want to find the strongest turbulence, identify possible recirculation zones, and see where winds are strongest. Keep the interface extremely simple and clean on desktop, phone, and tablet. Use MapLibre for the map. Consider React if it fits.

- Accept latitude and longitude in degrees and decimal minutes by default. Also support decimal degrees, degrees-minutes-seconds, and picking a point on the map.
- Default to a 5 × 5 mile simulation area centered on the selected point.
- The intended live workflow downloads HRRR for the next 12 hours and drives WindNinja’s momentum solver. If HRRR is unavailable, try a compatible forecast supported by WindNinja and display the actual source.
- Overlay 20 ft above-ground mean wind vectors in mph and a semitransparent raster for maximum velocity fluctuation, which we call prime. WindNinja produces prime when WRITE_TURBULENCE is enabled. Use the smokejumper-specific thresholds from our WindNinja source when available.
- Open on the first downloaded forecast hour and make it easy to step through the hours. Tapping the map should show local wind speed, direction, and prime. Let users inspect possible recirculation through the vector field. Skip automated operational alerts for now.
- Include topographic and satellite basemaps and active fire perimeters if feasible. Let users save and reopen a completed run offline. The live runtime target is under 20 minutes.
- Make the first draft runnable even if WindNinja or our branch is unavailable. In that case, include a clearly labeled 12-hour demo with synthetic wind and turbulence, label any sample thresholds, and let users import a precomputed result grid. Document the import format and what still needs live integration.
- Build and test the prototype in this directory. Include a README with the exact localhost startup command.
