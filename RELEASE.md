# Releasing husk

Maintainer checklist. (Not part of the npm package.)

## One-time setup

1. **Create the GitHub repository and push:**

   ```sh
   gh repo create swekkiekekkie/husk --public --source . --description "Read, restructure and document JavaScript/TypeScript codebases through a compact outline"
   git push -u origin master
   ```

2. **npm token:** create an *automation* access token on npmjs.com (Account → Access Tokens), and add it to the repository as the secret `NPM_TOKEN`:

   ```sh
   gh secret set NPM_TOKEN
   ```

3. **Repository settings** (optional, recommended): add topics (`refactoring typescript javascript codemod cli ai`), and enable branch protection on `master` requiring the CI check.

## Every release

1. Make sure `master` is green in CI.
2. Update `version` in `package.json` and add a `## [x.y.z] - YYYY-MM-DD` section at the top of `CHANGELOG.md`, with the link at the bottom.
3. Run the checks locally:

   ```sh
   pnpm typecheck && pnpm test && pnpm build
   pnpm corpus            # optional: the real-world refactor monkey (needs network)
   npm pack --dry-run     # review the package contents
   ```

4. Commit, tag and push:

   ```sh
   git commit -am "Release vX.Y.Z"
   git tag vX.Y.Z
   git push origin master vX.Y.Z
   ```

The **Release** workflow then checks that the tag matches `package.json`, runs the tests, publishes to npm with provenance, and creates the GitHub release with the notes from `CHANGELOG.md`.

To publish by hand instead (e.g. the very first time):

```sh
npm login
npm publish --access public          # prepublishOnly runs typecheck, tests and build
gh release create vX.Y.Z --title "husk X.Y.Z" --notes-file <(awk '/^## \[X.Y.Z\]/{on=1;next} /^## \[/{on=0} on' CHANGELOG.md)
```

## After publishing

```sh
npx husk-refactor@latest --version   # the command is `husk`; this runs it via the package name
```

Check that the README badges show the new version and a passing CI run.
