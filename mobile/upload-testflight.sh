#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${IOS_DISTRIBUTION_P12_BASE64:?Missing Apple Distribution certificate}"
: "${IOS_P12_PASSWORD:?Missing P12 password}"
: "${IOS_PROFILE_BASE64:?Missing App Store Connect provisioning profile}"
: "${ASC_PRIVATE_KEY_BASE64:?Missing App Store Connect API key}"
: "${ASC_KEY_ID:?Missing Key ID}" "${ASC_ISSUER_ID:?Missing Issuer ID}"
[[ "$ASC_KEY_ID" =~ ^[A-Z0-9]{10}$ && "$ASC_ISSUER_ID" =~ ^[[:xdigit:]-]{36}$ ]]

sign_dir=$(mktemp -d "$RUNNER_TEMP/crm-sign.XXXXXX")
keychain="$sign_dir/distribution.keychain-db"
keychain_password=$(openssl rand -hex 32)
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -f "$sign_dir/certificate.p12" "$sign_dir/AuthKey_${ASC_KEY_ID}.p8" "$sign_dir/profile.mobileprovision"
}
trap cleanup EXIT
printf '%s' "$IOS_DISTRIBUTION_P12_BASE64" | base64 -D > "$sign_dir/certificate.p12"
printf '%s' "$IOS_PROFILE_BASE64" | base64 -D > "$sign_dir/profile.mobileprovision"
printf '%s' "$ASC_PRIVATE_KEY_BASE64" | base64 -D > "$sign_dir/AuthKey_${ASC_KEY_ID}.p8"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$sign_dir/certificate.p12" -f pkcs12 -k "$keychain" -P "$IOS_P12_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
security cms -D -i "$sign_dir/profile.mobileprovision" > "$sign_dir/profile.plist"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$sign_dir/profile.plist"; }
team=$(plist 'TeamIdentifier:0')
uuid=$(plist UUID)
case "${1:-internal}" in
  internal)
    bundle_id=${IOS_BUNDLE_ID:-vn.ihome.crm}
    project=mobile/ios/App/App.xcodeproj
    scheme=App
    build="$GITHUB_RUN_NUMBER.$GITHUB_RUN_ATTEMPT"
    signing_profile="IHOME_SIGN_PROFILE=$uuid"
    internal=true
    ;;
  public)
    bundle_id=com.ihomecrm.mobile
    if [[ "$(plist 'Entitlements:aps-environment' 2>/dev/null || true)" != production ]]; then
      echo 'Public TestFlight requires a distribution profile with production Push Notifications.' >&2
      exit 1
    fi
    project=ios/iHomeCRM.xcodeproj
    scheme=iHomeCRM
    build=${PUBLIC_BUILD_NUMBER:?Missing public build number}
    [[ "$build" =~ ^[1-9][0-9]{0,3}\.[0-9]{1,2}\.[0-9]{1,2}$ ]]
    signing_profile="PROVISIONING_PROFILE_SPECIFIER=$uuid"
    internal=false
    ;;
  *) echo 'Expected internal or public.' >&2; exit 2 ;;
esac
[[ "$team" =~ ^[A-Z0-9]{10}$ && "$uuid" =~ ^[[:xdigit:]-]{36}$ ]]
[[ "$bundle_id" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]]
[[ "$(plist 'Entitlements:application-identifier')" == "$(plist 'ApplicationIdentifierPrefix:0').$bundle_id" ]]
[[ "$(plist 'Entitlements:get-task-allow')" == false ]]
if plist ProvisionedDevices >/dev/null 2>&1 || plist ProvisionsAllDevices >/dev/null 2>&1; then
  echo 'Select an App Store Connect distribution profile.' >&2; exit 1
fi
profiles="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
mkdir -p "$profiles"
cp "$sign_dir/profile.mobileprovision" "$profiles/$uuid.mobileprovision"

xcodebuild -project "$project" -scheme "$scheme" -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$sign_dir/CRM.xcarchive" \
  DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" \
  CURRENT_PROJECT_VERSION="$build" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY='Apple Distribution' "$signing_profile" \
  archive -quiet
if [[ "$internal" == false ]]; then
  app_plist="$sign_dir/CRM.xcarchive/Products/Applications/iHomeCRM.app/Info.plist"
  codesign -d --entitlements :- "${app_plist%/Info.plist}" > "$sign_dir/app-entitlements.plist"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :aps-environment' "$sign_dir/app-entitlements.plist")" == production ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app_plist")" == "$bundle_id" ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app_plist")" == "$build" ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app_plist")" == '1.0' ]]
fi
python3 - "$sign_dir/ExportOptions.plist" "$team" "$uuid" "$bundle_id" "$internal" <<'PY'
import plistlib, sys
path, team, profile, app, internal = sys.argv[1:]
with open(path, 'wb') as file:
    plistlib.dump(dict(method='app-store-connect', destination='upload', teamID=team,
                       signingStyle='manual', signingCertificate='Apple Distribution',
                       provisioningProfiles={app: profile}, manageAppVersionAndBuildNumber=False,
                       testFlightInternalTestingOnly=(internal == 'true')), file)
PY
xcodebuild -exportArchive -archivePath "$sign_dir/CRM.xcarchive" -exportPath "$sign_dir/export" \
  -exportOptionsPlist "$sign_dir/ExportOptions.plist" -authenticationKeyPath "$sign_dir/AuthKey_${ASC_KEY_ID}.p8" \
  -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID"
