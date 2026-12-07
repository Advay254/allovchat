# Changing the logo and icons

Nothing in the app depends on a particular logo. When the real artwork is ready, replace the files below. Every one of them can be replaced from the GitHub website or the GitHub mobile app (open the file, choose edit or upload, commit).

## Android app

| What | File | How to replace |
|---|---|---|
| Launcher icon artwork | `android/app/src/main/res/drawable/ic_launcher_foreground.xml` | Replace the file with a vector drawable, 108 by 108 units. Keep the artwork inside the middle 66 units, because phones crop the edges into circles, squares and other shapes. |
| Launcher icon background | `android/app/src/main/res/values/branding.xml`, the line `ic_launcher_background` | Change the colour code. |
| Themed icon (Android 13 and later) | `android/app/src/main/res/drawable/ic_launcher_monochrome.xml` | Replace with a single-colour version of the same artwork. The phone tints it. |
| Status bar and notification icon | `android/app/src/main/res/values/branding.xml`, the line `ic_stat` | Point it at `ic_stat_ghost` (the default), `ic_stat_mask`, or your own file. |
| The icon itself, if you make your own | a new file in `android/app/src/main/res/drawable/` | A vector drawable, 24 by 24 dp, one white shape on a transparent background. Android draws status bar icons as a plain silhouette and ignores any colour, so a detailed or coloured icon turns into a white blob. |
| Splash screen | nothing to replace | It shows a plain background and no logo, by design. |
| Opening animation wording and timing | `static/splash.js` | The wordmark letters, the tagline text (`Private chats on your own server`) and the timings are at the top of the file. It uses no logo. |
| Wordmark on the sign-in screen | `android/app/src/main/assets/setup.html`, the `wm` element | It is text set in the Anton font. Replace it with your own markup or an image. |
| App colours and fonts | `static/app-ui.css`, the `:root` block at the top | Change the colour codes and font names there. Anton and Inter are downloaded when the app is built. |

To switch the notification icon from the ghost to the mask, open `android/app/src/main/res/values/branding.xml` and change `@drawable/ic_stat_ghost` to `@drawable/ic_stat_mask`. Then start a new Android build.

## Website and installed web app

| What | File | How to replace |
|---|---|---|
| Logo shown in pages and in the app header | `static/logo-mark.svg` | Replace the file. Keep the same file name. It is used by the website, the web app and the Android app, so it must stay inside `static/`. |
| Browser tab icon (`/favicon.svg`) | `brand.go`, the constant `faviconSVG` | Replace the SVG text between the backticks. |
| Home-screen icons (`/icons/192.png`, `/icons/512.png`, `/icons/180.png`) and the share image (`/og.png`) | `brand.go` | These are drawn in Go from shapes, not loaded from files. To use a picture instead, change `icon` and `ogImage` in `brand.go` to serve a PNG. Ask for help with this one. |

## What the placeholders are

The launcher icon is a plain white speech bubble on the brand blue, and the status bar icon is the Ghost bubble. They are stand-ins and are not meant to be the final brand.
