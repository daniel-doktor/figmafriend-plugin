# Distribution Guide - FigmaFriend Plugin

## ✅ What's Ready

Your plugin is **fully prepared** for distribution:

- ✅ Git repository initialized
- ✅ All essential files staged
- ✅ Documentation created (README.md, INSTALLATION.md)
- ✅ Setup scripts created
- ✅ GitHub Actions workflow for releases
- ✅ Helper scripts for updates

## 🚀 Quick Setup (3 Steps)

### Step 1: Run Setup Script

```bash
cd /Users/ddo/Figma-Talk-Plugin/local-plugin-modification
./setup-github.sh
```

This interactive script will:
- Configure git (asks for your email/name)
- Create the initial commit
- Help you connect to GitHub
- Push everything automatically

### Step 2: Create GitHub Repository

1. Go to https://github.com/new
2. Repository name: `figmafriend-plugin` (or your choice)
3. Description: "AI-powered design assistant plugin for Figma"
4. Choose Private or Public
5. **Don't** initialize with README (we have one)
6. Click "Create repository"

### Step 3: Connect & Push

The setup script will prompt you for the repository URL, or run:

```bash
git remote add origin https://github.com/YOUR_USERNAME/REPO_NAME.git
git branch -M main
git push -u origin main
```

## 📦 Distribution Methods

### Method 1: GitHub Repository (Recommended)

**For you:**
- Push updates: `git push`
- Create releases: Tag versions (e.g., `git tag v1.0.0 && git push --tags`)

**For users:**
```bash
git clone https://github.com/YOUR_USERNAME/REPO_NAME.git
cd REPO_NAME
# Install in Figma: Plugins → Development → Import plugin from manifest...
```

**Updates:**
```bash
git pull
# Then reload plugin in Figma
```

### Method 2: GitHub Releases (For Non-Technical Users)

1. Create a release on GitHub
2. GitHub Actions will automatically create a ZIP file
3. Users download ZIP and install

**To create a release:**
```bash
git tag v1.0.0
git push --tags
# Then go to GitHub → Releases → Create release from tag
```

### Method 3: Direct ZIP Sharing

Create a ZIP manually:
```bash
zip -r figmafriend-plugin-v1.0.zip \
  manifest.json \
  code.js \
  ui.html \
  src/ \
  README.md \
  INSTALLATION.md
```

## 🔄 Update Workflow

### For You (Making Updates)

**Option A: Using helper script**
```bash
./package-scripts.sh update
```

**Option B: Manual**
```bash
git add .
git commit -m "Description of changes"
git push
```

### For Users (Getting Updates)

**If using Git:**
```bash
git pull
# Then reload plugin in Figma
```

**If using ZIP:**
- Download new ZIP
- Replace old files
- Reload plugin

## 📋 Files Included in Distribution

### Essential (Required)
- `manifest.json` - Plugin configuration
- `code.js` - Main plugin code
- `ui.html` - Plugin UI

### Important (Recommended)
- `src/talk_to_figma_mcp/server.ts` - MCP server code
- `README.md` - Documentation
- `INSTALLATION.md` - Installation guide
- `package.json` - Dependencies

### Optional
- `regression/run.ts` - Tests
- `tsconfig.json`, `tsup.config.ts` - Build config

## 🎯 Sharing Checklist

- [ ] Run `./setup-github.sh` to configure git
- [ ] Create GitHub repository
- [ ] Push code to GitHub
- [ ] Test installation from GitHub
- [ ] Create first release (optional)
- [ ] Share repository URL with users

## 💡 Pro Tips

1. **Versioning**: Use semantic versioning (v1.0.0, v1.1.0, v2.0.0)
2. **Releases**: Create releases for stable versions
3. **Changelog**: Update README.md with changes
4. **Issues**: Enable GitHub Issues for user feedback
5. **Private Repo**: Start private, make public later if desired

## 🆘 Troubleshooting

**Git not configured?**
```bash
git config user.email "your-email@example.com"
git config user.name "Your Name"
```

**Can't push?**
- Check GitHub authentication
- Verify repository URL
- Ensure you have write access

**Users can't install?**
- Must use Figma Desktop (not browser)
- MCP server must be running
- Check port configuration (default: 3055)

## 📞 Next Steps

1. **Run the setup script**: `./setup-github.sh`
2. **Create GitHub repo**: https://github.com/new
3. **Push your code**: Script will help or use manual commands
4. **Share the URL**: Give users the GitHub repository link

That's it! Your plugin is ready to share! 🎉

