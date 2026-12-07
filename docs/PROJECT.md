# Quake Pulse

The planet's earthquakes, live, as ripples on a world strip. A large or nearby quake flashes the
LEDs and (decided against sound, see Decisions).

Status: MVP built, tested on mockbar and BUSY Bar Emulator (firmware 1.4.1 and 1.3.1); not yet run on a device. Idea #3 of the catalog analysis
(score 28/30), see `research/catalog-analysis/report.md`.

## Concept

- The front is a dim world map squeezed into 72x16. Each recent quake is a dot at its location;
  a new one blooms as an expanding ripple, sized and coloured by magnitude.
- The text line names the latest notable quake: `M5.8 JAPAN · 12 MIN AGO`.
- It works anywhere with no setup; the "near me" alert is an extra that uses the location setting.

## Why the desk beats the phone

It's ambient and always on: you notice the planet moving without opening anything, and the
room sees it too. Phone quake apps are push notifications people end up muting.

## Catalog gap (evidence)

There's no earthquake, seismic or USGS match in any manifest or source (searched 2026-12-05 across
307 apps). The safety apps are `io.github.vvzvlad.airalert` (#23) and
`io.github.programistich.shahed` (#317), both about air threats.

## Data source

USGS GeoJSON summary feeds, no key, HTTP 200 on 2026-12-05 and 2026-12-06:

| Feed | URL | Size |
| --- | --- | --- |
| Past hour, M2.5+ | `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_hour.geojson` | about 1 KB |
| Past day, M4.5+ | `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson` | about 8.7 KB |

Each feature has `properties.mag`, `properties.place` (for example "D'Entrecasteaux Islands region"),
`properties.time` (epoch ms) and `geometry.coordinates` `[lon, lat, depth]`. Both sizes fit easily
in the default heap (`res.json()` handles about 70 KiB).

## Screens

- **Front:** the map (land in dark grey-green, sea black), dots for the day's M4.5+ quakes fading by
  age, and a ripple animation for anything new since the last poll. The text appears over the
  map in a small font, or the app alternates between map and text every few seconds; to be
  decided in the prototype.
- **Front, big quake (M6+ or near you):** full-width flash in orange, then
  `M6.4 · 230 KM FROM YOU`.
- **Back:** a list of the last five quakes: magnitude, place, time ago, depth. The count for the past
  24 h at the bottom.

## Controls

| Control | Action |
| --- | --- |
| Wheel | Step through recent quakes. The selected one is highlighted on the map and named. |
| OK | Toggle the list view on the front. |
| Start | Refresh now. |
| Back | Return to the live view; a second press quits. |

## Settings

- `min_alert_mag`: enum 5.0 / 6.0 / 7.0, default 6.0 (global alert threshold).
- `location`: `geolocation`, default `auto`. Used for "near me" alerts only.
- `near_km`: integer, default 300.

## MVP scope

- Poll the 1-hour feed every 2 minutes for new quakes and the 1-day M4.5+ feed every 15 minutes
  for the map.
- Pre-drawn world map strip (bitmap in the app), dot placement by simple equirectangular projection.
- LED blink and the orange flash on alerts. No sound (see Decisions).

## Out of scope

- Shake maps, tsunami warnings, regional networks other than USGS.

## Technical notes

- Projection: `x = (lon + 180) / 360 * 72`, `y = (90 - lat) / 180 * 16`. Crop the poles (lat
  above 75 or below -60) so the land gets more rows.
- De-duplicate by feature `id` so a quake doesn't ripple twice; remember the last seen ids in memory.
- Distance for "near me" with the haversine formula.
- **Unverified:** how the `geolocation` setting in `auto` mode resolves (IP lookup or the bar's own
  setting). If auto gives no coordinates, fall back to a keyless IP lookup, as
  `io.github.bepablop.next_train` does, or turn off "near me".

## Open questions

1. Can a 72x16 map be read as a world map at all? Prototype it first, before anything else.
2. Should small quakes near you (M3+) alert, given that some regions get several a day?
3. Is a sound for a far-away M6 welcome in an office, or should the global alert be silent?

## Decisions

1. **Can a 72x16 map be read as a world map?** Yes, at a glance: continents and the big gaps show, and quake dots sit
   where people expect them. The land is 354 of 1,152 cells (31%), so the resting frame is just over the 30% lit limit. The land is
   #181818 (decoration, Rule 1), which keeps it dim; say if the limit should count only bright pixels.
   Source: Natural Earth 110m land (public domain, via world-atlas), sampled at each cell's centre, cropped 75 N to 60 S. The
   bitmap is 16 strings of 72 characters in `src/main.ts`, drawn as one rectangle per run, merged downwards (about 100
   rectangles, sent once per map view).
2. **Text over the map, or alternate?** Alternate: the live view shows the map for 6 s, then the latest quake for 3 s. Text
   over a 16-row map is unreadable at this size. The card shows magnitude and region only; the time is on the back screen.
3. **Sound.** Not built. The sound format (`.snd`) is not documented in this repo's guide, and no sound file exists. The
   `sound` setting is dropped. Alerts are the orange flash and the LED blink, so open question 3 is answered by "silent
   apart from the light", the safe office default. Add a `.snd` later if it is wanted.
4. **OK (list view).** The spec's "list" is drawn as bars: the last ten quakes, height by magnitude, newest on the right, one
   bar per quake. Readable at a glance, and it fits 72 px where a text list cannot.
5. **Wheel.** Enters a selection: the selected quake gets a 6x6 ring on the map, then the card names it, alternating every 2 s.
   Back returns to live.
6. **Near-me threshold (open question 2).** M4.0 and up within the radius, not M3. Most areas get several M3s a day, which would
   flash the screen all day. The global threshold still applies anywhere (M5, M6 or M7, default M6).
7. **Location.** The `auto` mode gives no coordinates through the settings API (see the guide, section 11), so near-me alerts
   stay off until the person sets a fixed place. No IP lookup, per the brief. The back screen shows NEAR ME ON or OFF.
8. **Start-up baseline.** The first hour answer marks every quake on it as seen and does not alert. Restarting the app
   baselines again, so a restart never replays old alerts. Seen ids are kept in memory only.
9. **Polling.** Hour feed every 2 min (about 1 KB), day feed every 15 min (about 9 KB). Failures keep the last data; after 40 min
   without a good answer the card and the back screen say OFFLINE. Start refreshes both feeds.
10. **Drawing.** One 500 ms tick builds the frame; only changed elements are sent, and an element that goes away is cleared with a
    transparent 1 px rectangle. Most ticks send nothing.
11. **Limits in the build.** The map shows up to 60 quakes (the newest), the day list keeps up to 150 quakes from the last 24 h,
    and the flash shows the strongest new alert only.

12. **Review pass.** Dots and the list bars are coloured by magnitude (yellow 4.5-4.9, orange 5-5.9, red 6+) and fade in three
    steps by age. A new alert runs: orange flash 2 s, then a resting frame on black (magnitude in red, place or distance), then
    the map held 6 s with a ripple (4 frames of 300 ms). A plain new quake holds the map 4 s with the ripple. Offline keeps the
    dimmed map with a grey OFFLINE band. The back screen shows four rows, highlights the wheel's selected quake, and clears the
    footer by 7 px.

13. **BUSY Bar Emulator (firmware 1.4.1, and 1.3.1 for a launch and a screenshot).** The first runs crashed the app with a heap
    overflow about 10 s after start, and every draw after that was refused with 400.
    - The heap: the feed was read whole, and the frame was rebuilt and re-serialised every 300 ms, so garbage piled up beside the
      feed body. Fixed by streaming the feed (`readFeed`, 64-byte decode pieces), and by rebuilding the frame only when its key
      changes (`frameKey`). Heap peak at exit is now 91 to 104 KiB of 128 KiB (the firmware prints it on exit).
    - "Elements number limit exceeded": the firmware holds about 100 elements per app across front and back together (probed:
      100 accepted, 120 refused). The land (about 60 rectangles) plus the dots pushed past it. Fixed: the land is one `xpmbitmap`
      element (XPM2, '.' transparent, '#' land), dots are capped at 30 (newest), and every id the app has used stays on the
      screen as a stand-in, so the total is about 84.
    - "Expected a function" 400 on a draw: clearing a text with a rectangle of the same id. The firmware refuses an id that
      changes type, so a cleared element is now drawn as a transparent element of its own type (text or xpmbitmap).
    - Empty text is refused: an empty string draws a space. Draws go out in batches of at most 24 elements.
    - Fit: the place name is cut with `fitSmall` using widths measured with busy-lib `textWidth` (`test/parser.test.mjs` checks the
      table). The back's depth column moved to x=120 so "127 KM" clears the status icons.
    - Not reached on the emulator: the orange flash, the resting alert frame, the ripple hold, OFFLINE (the feed never failed),
      and the near-me alert. The hour feed was empty during the test, so no new quake arrived. A local feed stand-in needs
      `busy-emulator allow-local 8080`, which waits for the person's approval in the emulator window. Mockbar covers these states.
    - Controls checked on the emulator: Wheel (select, then list selection), OK (list), Back (leaves a mode; from live it quits,
      logged as "exited: finished"), Start (refresh, no errors). Settings checked: min_alert_mag, near_km and location
      (fixed, then auto again).

14. **Heap headroom and word cuts.** The emulator peaks were 96 to 105 KiB of 128 KiB, and the day feed grows with activity, so
    the manifest sets `"heap_size_kib": 192`. The margin is for a busy day, not for a leak: the app keeps at most 150 quakes
    (only mag, region, time, id and position), and each feed is read in pieces. Place names are cut at whole words
    (`fitWords`): "TIMOR LESTE" shows as "TIMOR" in the card and on the back. A first word that does not fit alone is cut.

15. **Draw refusals.** Frames are sent with a plain `fetch` that reads the real status. A 409 (screen busy, another owner) waits and
    resends the whole frame later, a 200 logs "screen free again" once, and any other refusal stops the frame and logs once per status
    (`test/draw.test.mjs`). Mockbar always answers 200, so the status paths are tested with a fake poster, not on the bar.
16. **Icons re-made from v5.** `busy-emulator icon` was run on `icons/variants/v5-front_8x8.png` and `v5-back_11x11.png`. The front
    matches v5 pixel for pixel. The back was rewritten as LA with ink (136,255) and transparent (0,0) on the v5 shape, to match the sibling apps.

17. **DESIGN.md applied, and waves to the felt reach (2026-12-07).** This replaces decisions 2, 4, 5, 10 and 12 where
    they differ. The 5-then-10 variation round in DESIGN.md was not run; the look below is a first proposal.
    - **Reach.** Allen, Wald and Worden (2012) intensity equation, hypocentral distance. The cut-off is MMI 2.5 up to
      M5, rising to III from M6: about 70 km at M4.5, 130 at M5, 260 at M6, 750 at M7 for a shallow quake. Checked on
      2026-12-07 against USGS "Did You Feel It?" distance medians for 30 shallow quakes (6 per magnitude band), km
      where the median report was still at least III / at least 2.5, middle value of the band:

      | Band | Reports, III | Reports, 2.5 | App |
      | --- | --- | --- | --- |
      | M4.4-4.6 | 36 | 113 | 70 |
      | M4.9-5.1 | 64 | 202 | 125 |
      | M5.9-6.1 | 308 | 760 | 260 |
      | M6.9-7.1 | 411 | 550 | 750 |
      | M7.5-7.8 | 1500 | 2000 | 1600 |

      The spread inside a band is large (M7: 230 to 1700 km), and the report bins are coarse. Cutting at II instead
      overshot large quakes two to three times. Deep subduction quakes are often felt further than the model says.
      "FAINT" means the model never reaches the cut-off at the surface.
    - **Two scales.** One LED of the world strip is about 550 km, so most reaches are smaller than an LED there. The
      world shows where; a close-up at a fixed 25 km per LED shows how far, with a 0.5 degree land grid (Natural Earth
      50m). Waves travel at one speed (24 LEDs a second) and stop at the felt radius, rounded to a baked size.
    - **Motion in the firmware.** `.anim` files: waves by colour and radius, world pulses, the wheel glow.
    - **DESIGN.md.** Magnitude is the one hero in `extra_large`; light falls off (wave trails, shaking field, bar tops);
      the alert is a sweep from the epicentre, not a flat orange block; the wheel has its yellow glow and spark; no data
      is grey `--` and a word; the back screen is plain grey and white. OK still toggles the list (a view, not a
      confirm). Start plays the waves.
    - **Emulator (firmware 1.5.1, and 1.4.1).** Waves, world, card and quit checked with the live feeds; the alert and
      large quakes with temporary fixtures. Heap peak 143 of 192 KiB. The close-up land takes about 330 ms to build.

18. **Zoom to the exact place (2026-12-07).**
    - **Camera.** World to close-up in five frames over 0.6 s, ease-in-out, the scale changing by the same ratio each
      step; back out in two steps over 0.24 s. The quake's LED travels with it from its place on the world to the
      centre of the close-up and never goes out. Four marks close on it on landing (`lock.anim`). 0.6 s is longer than
      the usual 300 ms for interface motion: at about one draw per 100 ms, 300 ms would be two frames.
    - **When it does not move.** Wheel turns only move the mark; the flight starts after 1.2 s of rest. Any key drops a
      flight at once. The `zoom` setting turns all of it off.
    - **Exact place.** USGS gives "35 km NE of Hanamaki, Japan". The front card shows the town, the back the offset and
      town. The picture itself is as exact as the epicentre LED (25 km) on a 55 km land grid.
    - **Costs.** A camera frame takes about 100 to 300 ms to build, so they are built ahead during the world view. An
      alert, or Start jumping to another quake, flies cold and shows two or three frames.
    - **Start** asks for new feeds only after the camera lands: parsing them mid-flight made the frames uneven.
    - **Emulator (firmware 1.5.1 and 1.4.1).** Zoom in and out, landing, zoom off, a wheel turn mid-flight and an alert
      (temporary fixture) checked by sampling the live screen. Heap peak 147 of 192 KiB.

19. **A better zoom (2026-12-07).** Replaces the camera, timing and costs of decision 18: five hard-edged frames read
    as jumps, and a two-frame way out was not visible at all.
    - **Picture.** An LED is lit by how much of its patch is land, from two sample lines, so coasts glide. The world
      view is the camera's own first picture, so nothing shifts at take-off. The land is now 0.25 degrees near and 1
      degree far (was 0.5), so the close-up is sharper.
    - **Timing.** Aim marks 500 ms on the world; 18 frames in over 900 ms; waves; card; the close-up again for 400 ms;
      12 of the same frames backwards over 600 ms. Back from a wheel-picked close-up also pulls out. All longer than
      the usual 300 ms for interface motion: this is the content, seen about four times a minute, and on a map the
      travel is the information.
    - **Speed.** One draw takes about 40 ms. The app's first renderer took 400 to 670 ms per frame; painting stretches
      of land with native fills brought it to about 150 ms. A flight waits for all 18 frames, so a cold one (alert,
      wheel, Start to another quake) holds the target marks for about 3 s.
    - **Why not an .anim.** The firmware would play it more smoothly, but `assets/upload` is not open to apps.
    - **Heap.** Peak 222 KiB with the frames and the finer land; the manifest asks for 320, since an overflow restarts
      the bar.
    - **Emulator (firmware 1.5.1).** The cycle, Back from a close-up and an alert (temporary fixture) sampled from the
      live screen: frames about 50 ms apart in and out. Not re-checked on 1.4.1.

20. **Tour every quake (2026-12-07).** The live view used to cycle only the quakes of the last three hours (at most
    three), and every restart (launch, first data, Back, OK, the end of an alert) went back to the newest. In practice
    it zoomed into the same quake again and again. Now it visits every quake of the day in turn, newest to oldest, and a
    restart carries on with the next one. A new quake on the map, or Start, is visited next. Only the world's pulses
    still mark the last three hours.

## Not verified

- A device: not yet. The alert, ripple, OFFLINE and near-me states on the emulator: not reached (see 13).
- The map and card glyphs are mockbar's approximation of the firmware fonts; check the real text widths once on a bar. Names
  too long for the card are cut at whole words.
- The zoom's frame pacing on a device, whose JavaScript and drawing speed may differ from the emulator's.
