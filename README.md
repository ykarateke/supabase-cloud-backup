# 🚀 Supabase Cloud Backup

> **⚠️ Important Note:** This tool is designed for **Supabase Cloud** projects. If you're using **Coolify** or a **self-hosted Supabase instance** on your own VPS, please use [supabase-backup-script](https://github.com/ykarateke/supabase-backup-script) instead.

A comprehensive TypeScript backup solution for Supabase Cloud projects. This tool creates complete backups of your Supabase project including database, storage, authentication, edge functions, and metadata.

## ✨ Features

### 🗄️ Database Backup
- **Dual Format Dumps**: Creates both custom binary (`.dump`) and plain SQL (`.sql`) formats
- **Schema-only Backup**: Separate schema export for quick restoration
- **PostgreSQL Functions**: Exports all stored procedures and functions as executable SQL
- **RLS Policies**: Exports Row Level Security policies as `CREATE POLICY` statements
- **Triggers**: Exports database triggers with full definitions
- **Metadata Listings**: Tables and indexes listings (like `\dt` and `\di` in psql)

### 📦 Storage Backup
- **Bucket Contents**: Downloads all files from specified storage buckets
- **Bucket Configuration**: Exports bucket settings and metadata
- **Per-bucket Error Handling**: One bucket failure doesn't stop others

### 🔐 Authentication Backup
- **User Data**: Exports user information and metadata
- **Auth Settings**: Backs up authentication configuration

### ⚡ Edge Functions Backup
- **Source Code**: Downloads full source code of all edge functions using Supabase CLI
- **Function Metadata**: Exports function configuration and settings

### 📊 Metadata & Configuration
- **Project Information**: Exports project settings and configuration
- **Migrations**: Saves database migration history
- **Database Listings**: Comprehensive table and index reports

### 🗜️ Compression
- **tar.gz Archive**: Automatic compression of entire backup
- **Configurable**: Can be disabled or configured per backup

### 🛡️ Safety Features
- **Pre-flight Checks**: Validates environment before backup (DNS, database connection, disk space, tools)
- **Project Verification**: Ensures project is active and healthy
- **Error Handling**: Detailed error reporting and logging
- **Restore Confirmation**: Safety prompts to prevent accidental data loss

## 📋 Prerequisites

### Required Software

1. **Node.js** (v18 or later)
   ```bash
   node --version
   ```

2. **PostgreSQL 15** (for pg_dump/pg_restore)
   ```bash
   # macOS
   brew install postgresql@15

   # Add to PATH (add to ~/.zshrc or ~/.bashrc)
   export PATH="/usr/local/opt/postgresql@15/bin:$PATH"

   # Verify
   pg_dump --version  # Should show 15.x
   ```

3. **Supabase CLI** (for edge functions)
   ```bash
   # macOS
   brew install supabase/tap/supabase

   # Verify
   supabase --version
   ```

### Required Credentials

You'll need the following from your Supabase project:

1. **Project Reference** - Found in Project Settings > General
2. **Access Token** - Generate at https://supabase.com/dashboard/account/tokens
3. **Database Password** - Found in Project Settings > Database
4. **Service Role Key** - Found in Project Settings > API (required for storage/auth)
5. **Database Connection Details** - Found in Project Settings > Database > Connection String

## 🚀 Installation

1. **Clone the repository**
   ```bash
   git clone https://github.com/ykarateke/supabase-cloud-backup.git
   cd supabase-cloud-backup
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```

4. **Edit `.env` file with your credentials**
   ```bash
   # Required
   SUPABASE_PROJECT_REF=your-project-ref
   SUPABASE_ACCESS_TOKEN=sbp_your_access_token
   SUPABASE_DB_PASSWORD=your_db_password
   SUPABASE_SERVICE_ROLE_KEY=your_service_role_key

   # Database connection (get from Connection String in Dashboard)
   SUPABASE_DB_HOST=aws-0-eu-central-1.pooler.supabase.com
   SUPABASE_DB_USER=postgres.your-project-ref
   SUPABASE_DB_PORT=5432
   ```

   **Finding Database Host:**
   - Go to Project Settings > Database > Connection String
   - Look for the `URI` mode connection string
   - Extract hostname from: `postgresql://postgres.xxx:pwd@[HOSTNAME]:5432/postgres`
   - For EU projects: Usually `aws-0-eu-central-1.pooler.supabase.com`
   - For US projects: Usually `aws-0-us-east-1.pooler.supabase.com`

5. **Build the project**
   ```bash
   npm run build
   ```

## 📖 Usage

### Create a Backup

**Using npm script:**
```bash
npm run dev
```

**Using CLI arguments (overrides .env):**
```bash
npm run dev -- --project-ref xxx --token yyy --db-password zzz
```

**Available CLI options:**
```bash
-c, --config <path>           Config file path (default: config/config.yaml)
-p, --project-ref <ref>       Supabase project reference
-t, --token <token>           Supabase access token
--service-role-key <key>      Service role key
--db-password <password>      Database password
-o, --output <dir>            Output directory (default: ./backups)
--include <items...>          Only run specific steps (e.g., db storage auth)
--compress <mode>             Compression mode: tar.gz | zip | none
--dry-run                     Simulate without making changes
-v, --verbose                 Detailed logging
```

### Restore a Backup

**From custom format (binary):**
```bash
npm run restore -- backups/2025-01-15T12-30-00-000Z/db/full-dump.dump --confirm
```

**From SQL format:**
```bash
npm run restore -- backups/2025-01-15T12-30-00-000Z/db/full-dump.sql --confirm
```

**Restore options:**
```bash
--schema-only        Restore only schema (no data)
--data-only          Restore only data (no schema)
--no-clean           Don't drop existing objects
--confirm            Skip confirmation prompt (REQUIRED)
-v, --verbose        Detailed output
```

### List Available Backups

```bash
npm run list
```

## 📁 Backup Structure

```
backups/
└── 2025-01-15T12-30-00-000Z/
    ├── db/
    │   ├── full-dump.dump       # Custom binary format (for pg_restore)
    │   ├── full-dump.sql        # Plain SQL format
    │   ├── schema.sql           # Schema-only dump
    │   ├── functions.sql        # PostgreSQL functions (CREATE FUNCTION...)
    │   ├── policies.sql         # RLS policies (CREATE POLICY...)
    │   ├── policies.json        # Policy metadata
    │   ├── triggers.sql         # Trigger definitions
    │   ├── triggers.json        # Trigger metadata
    │   └── rls.json            # RLS configuration
    ├── storage/
    │   ├── buckets.json        # Bucket configuration
    │   ├── _backup_summary.json
    │   └── [bucket-name]/      # Files from each bucket
    ├── auth/
    │   ├── users.json          # User data
    │   └── settings.json       # Auth configuration
    ├── edge-functions/
    │   ├── functions.json      # Function metadata
    │   └── supabase/functions/ # Source code
    │       ├── function-1/
    │       │   ├── index.ts
    │       │   └── deno.json
    │       └── function-2/
    │           └── index.ts
    ├── metadata/
    │   ├── project.json        # Project information
    │   ├── migrations.json     # Migration history
    │   ├── tables.txt          # Table listings
    │   ├── indexes.txt         # Index listings
    │   └── functions.json      # Edge function metadata
    └── summary.json            # Backup summary
```

**If compression is enabled:**
```
backups/
├── 2025-01-15T12-30-00-000Z.tar.gz
└── 2025-01-15T12-30-00-000Z-summary.json
```

## ⚙️ Configuration

### Using YAML Config (Advanced)

Create `config/config.yaml`:

```yaml
supabase:
  project_ref: env:SUPABASE_PROJECT_REF
  access_token: env:SUPABASE_ACCESS_TOKEN
  service_role_key: env:SUPABASE_SERVICE_ROLE_KEY
  db_password: env:SUPABASE_DB_PASSWORD
  db_host: env:SUPABASE_DB_HOST
  db_user: env:SUPABASE_DB_USER
  db_port: 5432

backup:
  output_dir: ./backups
  logs_dir: ./logs
  compress: tar.gz
  remove_after_compress: false
  retention_days: 7

  include:
    db_dump: true
    schema_only: true
    policies: true
    database_functions: true
    storage: true
    auth: true
    edge_functions: true
    metadata: true

  storage:
    buckets: []  # Empty = all buckets

runtime:
  dry_run: false
  verbose: false
  concurrency: 1
  timeout_seconds: 900
```

### Environment Variables

All configuration can be overridden with environment variables:

```bash
# Supabase
SUPABASE_PROJECT_REF=xxx
SUPABASE_ACCESS_TOKEN=xxx
SUPABASE_DB_PASSWORD=xxx
SUPABASE_SERVICE_ROLE_KEY=xxx
SUPABASE_DB_HOST=xxx
SUPABASE_DB_USER=xxx
SUPABASE_DB_PORT=5432

# Backup
BACKUP_OUTPUT_DIR=./backups
BACKUP_LOGS_DIR=./logs
BACKUP_COMPRESS=tar.gz
BACKUP_RETENTION_DAYS=7

# Runtime
BACKUP_DRY_RUN=false
BACKUP_VERBOSE=false
```

## 🔧 Troubleshooting

### pg_dump Version Mismatch

**Error:** `server version: 15.8; pg_dump version: 14.x`

**Solution:**
```bash
# Install PostgreSQL 15
brew install postgresql@15

# Add to PATH
export PATH="/usr/local/opt/postgresql@15/bin:$PATH"

# Verify
pg_dump --version
```

### DNS Resolution Failed

**Error:** `Failed to resolve db.xxx.supabase.co`

**Solution:** Use the correct database hostname from your connection string:
- For EU: `aws-0-eu-central-1.pooler.supabase.com`
- For US: `aws-0-us-east-1.pooler.supabase.com`

### Edge Functions Not Downloading

**Solution:** Make sure Supabase CLI is installed and updated:
```bash
brew upgrade supabase/tap/supabase
supabase --version
```

### Pre-flight Checks Failed

Run with verbose mode to see detailed error messages:
```bash
npm run dev -- --verbose
```

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## 📄 License

MIT License - see [LICENSE](LICENSE) file for details

## 👤 Author

**Yasin Karateke**
- GitHub: [@ykarateke](https://github.com/ykarateke)

## 🙏 Acknowledgments

- Built with TypeScript and Node.js
- Uses Supabase Management API and CLI
- Inspired by production backup best practices

## 📚 Related Projects

- [supabase-backup-script](https://github.com/ykarateke/supabase-backup-script) - Bash script for Coolify/self-hosted Supabase instances

---

**⭐ If this project helps you, please consider giving it a star!**
