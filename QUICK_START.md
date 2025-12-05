# Quick Start - Share Your Plugin

## Option 1: Automated Setup (Easiest)

Run the setup script:

```bash
cd /Users/ddo/Figma-Talk-Plugin/local-plugin-modification
./setup-github.sh
```

The script will:
- ✅ Configure git (if needed)
- ✅ Create the initial commit
- ✅ Help you connect to GitHub
- ✅ Push everything to GitHub

## Option 2: Manual Setup

### 1. Configure Git (one-time)
```bash
git config user.email "your-email@example.com"
git config user.name "Your Name"
```

### 2. Create Commit
```bash
git commit -m "Initial release: FigmaFriend plugin"
```

### 3. Create GitHub Repo
- Go to https://github.com/new
- Create repository (don't initialize with README)
- Copy the repository URL

### 4. Push to GitHub
```bash
git remote add origin https://github.com/YOUR_USERNAME/REPO_NAME.git
git branch -M main
git push -u origin main
```

## Sharing with Others

Once on GitHub, share the repository URL. Users can:

```bash
# Clone the repository
git clone https://github.com/YOUR_USERNAME/REPO_NAME.git
cd REPO_NAME

# Install in Figma
# Plugins → Development → Import plugin from manifest...
# Select manifest.json

# For updates
git pull
# Then reload plugin in Figma
```

## Creating Releases

For versioned releases:

1. Go to your GitHub repo → Releases → Create a new release
2. Tag: `v1.0.0`
3. Add release notes
4. Publish

Users can download specific versions from releases.

