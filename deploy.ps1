# '3urfti — put the website online with Google Cloud.
#
# Run it from this folder in PowerShell:
#     .\deploy.ps1 -ProjectId your-project-id
#
# The first time, it switches on the Google Cloud parts we need, makes the Firestore database
# and creates the login-cookie secret. After that, running it again just uploads your latest changes.
# What it uses:
#   Cloud Run  — runs server/server.js (and so the website) at a public https:// address
#   Firestore  — the database that keeps accounts, requests and chats

param(
  [Parameter(Mandatory = $true)] [string]$ProjectId,
  [string]$Region = "europe-west1",   # Belgium: inside Cloud Run's free tier and close to the Gulf
  [string]$Service = "urfti"          # the name of the app inside Cloud Run
)

$ErrorActionPreference = "Continue"

function Step($message) { Write-Host "`n==> $message" -ForegroundColor Cyan }
function Stop-With($message) { Write-Host "`nStopped: $message" -ForegroundColor Red; exit 1 }
function Invoke-Gcloud {
  & gcloud @args
  if ($LASTEXITCODE -ne 0) { Stop-With "this step failed: gcloud $($args -join ' ')" }
}

Set-Location $PSScriptRoot

Step "Using project $ProjectId"
Invoke-Gcloud config set project $ProjectId --quiet

$billing = & gcloud billing projects describe $ProjectId --format="value(billingEnabled)" 2>$null
if ($billing -eq "False") {
  Stop-With "billing is off for this project. Link a billing account at https://console.cloud.google.com/billing (the free tier still applies)."
}

Step "Switching on Cloud Run, Cloud Build, Artifact Registry and Firestore (takes a minute the first time)"
Invoke-Gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firestore.googleapis.com

Step "Making the Firestore database (skipped if it already exists)"
& gcloud firestore databases describe --database="(default)" --format="value(name)" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  Invoke-Gcloud firestore databases create --database="(default)" --location=$Region --type=firestore-native
} else {
  Write-Host "Already there."
}

Step "Letting the server use the database and build itself"
$number = & gcloud projects describe $ProjectId --format="value(projectNumber)"
$robot = "serviceAccount:$number-compute@developer.gserviceaccount.com"
Invoke-Gcloud projects add-iam-policy-binding $ProjectId --member=$robot --role=roles/datastore.user --condition=None --quiet --format=none
Invoke-Gcloud projects add-iam-policy-binding $ProjectId --member=$robot --role=roles/run.builder --condition=None --quiet --format=none

# The login-cookie secret is made once, on the first deploy. Later deploys keep the same one,
# so students stay logged in.
$extra = @()
& gcloud run services describe $Service --region=$Region --format="value(name)" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  $extra = @("--set-env-vars=SESSION_SECRET=$secret")
}

Step "Uploading and starting the site (3-5 minutes)"
Invoke-Gcloud run deploy $Service --source . --region=$Region --allow-unauthenticated --max-instances=3 --quiet @extra

$url = & gcloud run services describe $Service --region=$Region --format="value(status.url)"
Write-Host "`nDone! '3urfti is online at: $url" -ForegroundColor Green
