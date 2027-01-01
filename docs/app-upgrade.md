# Move an app to the current shared packages

```bash
pnpm dlx --package @tangle-network/agent-app agent-app-upgrade .          # print the plan
pnpm dlx --package @tangle-network/agent-app agent-app-upgrade . --write  # change every pin
```

A folder below the app with its own npm, yarn or pnpm lockfile is not part of the app, and neither is one that the app's workspace list leaves out. The command leaves both alone, and the plan names each that uses a shared package. Run the command in that folder to move it too.

It works on an app with nothing installed, and it runs none of the code it downloads. In a Git checkout, add new manifests to Git before running the command so it can include them in the upgrade.

1. It takes the newest agent-app, or `--to <version>`, and finds published versions of the app's other `@tangle-network` packages that accept one another. A package that still fits stays. One that must move goes to the newest release of the major agent-app was tested with, or of the app's own major when a package that stays needs it.
2. No workspace goes below a version it already has. Where workspaces differ, the plan names each one, and all get the same version. If a package also depends on one of the app's packages, the command looks for a version both can use. When their ranges require two copies, the plan names both under “Change by hand”.
3. With `--write` it changes each pin: dependencies, pnpm catalogs, overrides for the whole app, and the release-age lists, where a moved package is added when nothing there covers it. It writes only after every package has been read, so a failed download changes nothing.
4. It leaves these alone and lists them for you when they disagree with the new versions: an override for one package only, a patch made for a version, a range, and a place it does not know.
5. It names each other library, such as React or Playwright, that fit before the move and is too old after it, and each package the app lacks. Two packages that need different versions of a missing one stop the move.
6. It compares the old and new packages and prints each import that is gone, with its file, line and new home, and each app function whose name the shared package also exports, because that is often an old copy.

Then make the lockfile, and run the type check, the tests and the browser journeys. A changed signature or behaviour shows up only there.
