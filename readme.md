# Git Extract

A simple VS Code extension to export changed files from selected Git commits.


# Compile Extension

```bash
npm install
npm run compile
```


# Build VSIX file

```bash
npm install -g @vscode/vsce     # only once
vsce package --no-dependencies
# → git-extract-1.0.0.vsix
```

