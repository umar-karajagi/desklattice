@echo off
setlocal enabledelayedexpansion

echo === DeskLattice Windows source candidate Windows 11 x64 Build Script ===
echo Upstream Baseline: d3ara1n/asterism v2.2.0 (20170708384bbe2cc426e2051a8af0da2c13849d)
echo.

where node >nul 2>nul || (echo ERROR: Node.js 22.22.2+ is required. & exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm 12.2.3+ is required. & exit /b 1)
node -v
npm -v

echo [1/4] Building Rust native Windows core (native\desklattice-win-core)...
where rustup >nul 2>nul || (echo ERROR: rustup is required. & exit /b 1)
where link.exe >nul 2>nul || (echo ERROR: Run this script from the x64 Visual Studio Developer Command Prompt. & exit /b 1)
pushd native\desklattice-win-core
rustup run stable-x86_64-pc-windows-msvc cargo test --locked --target x86_64-pc-windows-msvc
if errorlevel 1 (popd & echo ERROR: MSVC cargo test failed & exit /b 1)
rustup run stable-x86_64-pc-windows-msvc cargo build --locked --release --target x86_64-pc-windows-msvc
if errorlevel 1 (popd & echo ERROR: MSVC cargo build failed & exit /b 1)
if not exist target\x86_64-pc-windows-msvc\release\desklattice_win_core.dll (popd & echo ERROR: Missing MSVC native DLL & exit /b 1)
copy /Y target\x86_64-pc-windows-msvc\release\desklattice_win_core.dll desklattice-win-core.win32-x64-msvc.node >nul
if errorlevel 1 (popd & echo ERROR: Native addon copy failed & exit /b 1)
popd

echo [2/4] Installing dependencies and running full upstream + DeskLattice checks/tests...
call npm ci
if errorlevel 1 (echo ERROR: npm ci failed & exit /b 1)
call npm run typecheck
if errorlevel 1 (echo ERROR: typecheck failed & exit /b 1)
call npm test
if errorlevel 1 (echo ERROR: unit tests failed & exit /b 1)
call npx --no-install vitest run tests/mock-window-harness/acceptance.test.ts
if errorlevel 1 (echo ERROR: mock-window acceptance tests failed & exit /b 1)

echo [3/4] Building DeskLattice Electron application and packaging Windows x64 NSIS installer (publish never)...
call npm run make
if errorlevel 1 (echo ERROR: npm run make failed & exit /b 1)

echo [4/4] SHA-256 Checksums of out\*.exe:
for %%F in (out\*.exe) do (
  certutil -hashfile "%%F" SHA256
)
echo Done. Independent data dir: %%LOCALAPPDATA%%\DeskLattice\data
endlocal
