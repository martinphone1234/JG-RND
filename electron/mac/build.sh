#!/bin/sh
# Builds release/RND-Editor-<version>-mac-arm64.dmg, which holds the installer and the uninstaller.
# Needs macOS with the Xcode command line tools, and `npm ci` first. Not signed with an Apple
# certificate: on other Macs the owner has to allow it in System Settings > Privacy & Security.
set -e
cd "$(dirname "$0")/../.."
VERSION=$(node -p 'require("./package.json").version')
PARTS=release/mac-parts
UNINSTALLER="$PARTS/Uninstall RND Editor.app"
rm -rf "$PARTS" release/mac-arm64; mkdir -p "$PARTS/root" "$PARTS/scripts" "$PARTS/resources" "$PARTS/dmg"

osacompile -o "$UNINSTALLER" electron/mac/uninstall.applescript
cp electron/mac/icon.icns "$UNINSTALLER/Contents/Resources/applet.icns"
rm -f "$UNINSTALLER/Contents/Resources/Assets.car"
plutil -remove CFBundleIconName "$UNINSTALLER/Contents/Info.plist" 2>/dev/null || true
plutil -replace CFBundleIdentifier -string local.rnd-editor.uninstaller "$UNINSTALLER/Contents/Info.plist"
codesign --force --deep -s - "$UNINSTALLER"

npx vite build
npx electron-builder --mac --arm64 --publish never
APP="release/mac-arm64/RND Editor.app"
codesign --verify --deep --strict "$APP"

# The installer shows the disclaimer, which has to be accepted
ditto "$APP" "$PARTS/root/RND Editor.app"
cp electron/mac/postinstall "$PARTS/scripts/"
sed -E 's/^#+ //; s/\*\*//g' DISCLAIMER.md > "$PARTS/resources/disclaimer.txt"
pkgbuild --analyze --root "$PARTS/root" "$PARTS/components.plist" >/dev/null
# Always install to Applications, even if another copy of the app is somewhere on the Mac
plutil -replace 0.BundleIsRelocatable -bool NO "$PARTS/components.plist"
pkgbuild --root "$PARTS/root" --component-plist "$PARTS/components.plist" --scripts "$PARTS/scripts" \
  --identifier local.rnd-editor --version "$VERSION" --install-location /Applications "$PARTS/app.pkg"
MIN_MACOS=$(plutil -extract LSMinimumSystemVersion raw "$APP/Contents/Info.plist")
cat > "$PARTS/distribution.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>RND Editor $VERSION</title>
  <license file="disclaimer.txt"/>
  <options customize="never" require-scripts="false" hostArchitectures="arm64"/>
  <domains enable_localSystem="true"/>
  <volume-check><allowed-os-versions><os-version min="$MIN_MACOS"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="app"/></choices-outline>
  <choice id="app" title="RND Editor"><pkg-ref id="local.rnd-editor"/></choice>
  <pkg-ref id="local.rnd-editor" version="$VERSION">app.pkg<must-close><app id="local.rnd-editor"/></must-close></pkg-ref>
</installer-gui-script>
XML
productbuild --distribution "$PARTS/distribution.xml" --resources "$PARTS/resources" --package-path "$PARTS" \
  "$PARTS/dmg/Install RND Editor.pkg"

ditto "$UNINSTALLER" "$PARTS/dmg/Uninstall RND Editor.app"
DMG="release/RND-Editor-$VERSION-mac-arm64.dmg"
rm -f "$DMG"
# macOS sometimes reports the new image as busy for a moment
for try in 1 2 3; do
  if hdiutil create -ov -volname "RND Editor $VERSION" -srcfolder "$PARTS/dmg" -format UDZO "$DMG"; then break; fi
  if [ $try = 3 ]; then echo "The disk image could not be made." >&2; exit 1; fi
  sleep 3
done
rm -rf "$PARTS"
echo "Made $DMG"
