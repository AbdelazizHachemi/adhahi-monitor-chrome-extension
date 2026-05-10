# Privacy Policy — Adhahi.dz Monitor

This extension monitors availability information on `adhahi.dz` and notifies the user when booking becomes available for the selected wilaya.

## Data we collect

We do **not** collect personal data and we do **not** sell or share data with third parties.

## Data stored locally

The extension stores the following **locally on your device** using Chrome local storage:

- Selected wilaya (`wilayaName`, `wilayaCode`)
- Monitoring settings (enabled/disabled, check interval)
- A local history of recent checks (status + timestamp)

## Network requests

The extension requests availability data from:

- `https://adhahi.dz/api/v1/public/wilaya-quotas`

If needed, it may also open `https://adhahi.dz/register` in a background tab to verify status from the page UI (DOM fallback).

## Contact

Author: Hachemi Abdelaziz  
Instagram: `https://www.instagram.com/abdelaziz__hachemi/?hl=en`

