# Photo Storage

## Overview

The KP Rück backend stores photos for two reports on an incident: the Reko (field reconnaissance) report and the Schadenplatz-Rapport filed from `/feld`. Both go through the same `PhotoStorageService` (`backend/app/services/photo_storage.py`) into the same per-incident directory; only the routes and who may read them differ. Photos are stored on disk and require persistent storage (a compose volume, or a Railway volume) to survive container restarts.

## Storage Strategy

### Directory Structure
```
{PHOTOS_DIR}/                      # Configurable root directory
├── {incident-uuid-1}/             # One directory per incident
│   ├── {photo-uuid-1}.jpg
│   ├── {photo-uuid-2}.jpg
│   └── ...
├── {incident-uuid-2}/
│   └── ...
└── ...
```

### File Processing
- **Format**: All photos are converted to JPEG (regardless of upload format)
- **Compression**: JPEG quality 85 with optimization enabled
- **Resizing**: Images wider than 1920px are resized (aspect ratio preserved)
- **File naming**: Photos are saved as `{uuid}.jpg` (random UUID)
- **Max size**: 10MB per file (before compression)
- **Max count**: 20 photos per report

## Railway Deployment

### Volume Setup

1. **Attach Volume to Backend Service:**
   - In Railway dashboard → Backend service → Settings → Volumes
   - Mount path: `/mnt/data`
   - Size: As needed for your photos (recommended: 5GB+)

2. **Set Environment Variable:**
   ```bash
   PHOTOS_DIR=/mnt/data/photos
   ```

   This tells the backend to store photos on the persistent volume instead of the ephemeral container filesystem.

### Startup Process

The `start.sh` script automatically:
1. Creates the photos directory if it doesn't exist
2. Verifies the directory is writable
3. Logs the photo storage location for debugging
4. Fails the container startup if the directory isn't writable

Example startup logs:
```
Starting KP Rück Backend...
Environment: PORT=8000, DATABASE_URL=postgresql+asyncpg://...
Photo storage directory: /mnt/data/photos
Creating photos directory: /mnt/data/photos
Photos directory ready: /mnt/data/photos
Running database migrations...
```

### Environment Variables

| Variable | Default | Production Value | Description |
|----------|---------|------------------|-------------|
| `PHOTOS_DIR` | `data/photos` | `/mnt/data/photos` | Root directory for photo storage |
| `MAX_PHOTO_SIZE_MB` | `10` | `10` | Maximum file size in MB |
| `MAX_PHOTOS_PER_REPORT` | `20` | `20` | Maximum photos per Reko report |

## Testing

### Local Development
```bash
cd backend

# Run photo storage tests
uv run pytest tests/test_services/test_photo_storage.py -v

# Run all tests
uv run pytest
```

All tests should pass with 99% code coverage for `photo_storage.py`.

### Manual Testing

1. **Start backend locally:**
   ```bash
   cd backend
   uv run uvicorn app.main:app --reload
   ```

2. **Log in as an editor and generate the Reko link for an incident:**
   ```bash
   # The route is editor/admin only and reads the session cookie; its arguments are
   # query parameters, not a JSON body.
   curl -c /tmp/kp.cookies -X POST http://localhost:8000/api/auth/login \
     -d "username=<editor>" -d "password=<password>"

   curl -b /tmp/kp.cookies -X POST \
     "http://localhost:8000/api/reko/generate-link?incident_id=YOUR_INCIDENT_UUID"
   ```
   Without `personnel_id` the answer carries a per-incident form `token` (and a `/reko?…` link). With `&personnel_id=…` it returns a bound `/feld` token instead, which the Reko photo route below does not accept.

3. **Upload a test photo:**
   ```bash
   # The token comes from the generate-link response above.
   REKO_TOKEN=...

   curl -X POST http://localhost:8000/api/reko/YOUR_INCIDENT_UUID/photos \
     -H "X-Reko-Token: $REKO_TOKEN" \
     -F "file=@/path/to/test-image.jpg"
   ```

4. **Verify photo was saved:**
   ```bash
   ls -lh data/photos/YOUR_INCIDENT_UUID/
   ```

5. **Access photo via browser:**
   ```
   http://localhost:8000/api/photos/YOUR_INCIDENT_UUID/FILENAME.jpg
   ```

### Volume Simulation (Docker)

Test with a volume mount to simulate Railway:

```bash
# Create local volume directory
mkdir -p /tmp/test-photos

# Run with volume mount
docker run -it \
  -v /tmp/test-photos:/mnt/data \
  -e PHOTOS_DIR=/mnt/data/photos \
  -e DATABASE_URL=your_db_url \
  -p 8000:8000 \
  your-backend-image

# Verify photos persist
ls -lh /tmp/test-photos/photos/
```

## API Endpoints

### Photo Upload
```http
POST /api/reko/{incident_id}/photos
Headers:
  X-Reko-Token: {form_token}
  Content-Type: multipart/form-data
Body:
  file: (binary)

Response:
  { "filename": "550e8400-e29b-41d4-a716-446655440000.jpg" }
```

### Photo Serving
```http
GET /api/photos/{incident_id}/{filename}
  (an authenticated session, OR ?token=<viewer share token> – 401 otherwise)

Response:
  Image file (image/jpeg)
  Cache-Control: private, max-age=3600
```

The same route also takes an editor session instead of the token (the board attaching a photo a crew sent over WhatsApp); `?report_id=` then picks the report to attach to.

### Photo Deletion
```http
DELETE /api/reko/{incident_id}/photos/{filename}
Headers:
  X-Reko-Token: {form_token}

Response:
  { "success": true }
```

### Schadenplatz-Rapport photos

Same storage and directory, separate doors – a rapport photo is never served by `GET /api/photos/…` to a share link (see below).

| Route | Who | Purpose |
|---|---|---|
| `POST /api/feld/incidents/{incident_id}/photos?token=…&personnel_id=…` | `/feld` token + a person assigned to that Schadenplatz | Upload (multipart `file`) |
| `DELETE /api/feld/incidents/{incident_id}/photos/{filename}?token=…&personnel_id=…` | same | Remove a mis-tapped photo |
| `GET /api/feld/incidents/{incident_id}/photos/{filename}?token=…&personnel_id=…` | same, and the file must be listed by that incident's rapport | Read it back on the phone (`/feld` has no session) |
| `POST /api/incidents/{incident_id}/rapport/photos` | editor session | The board attaching a photo for the crew |
| `DELETE /api/incidents/{incident_id}/rapport/photos/{filename}` | editor session | Remove it again |

The first photo creates the rapport as a draft if none exists yet. Uploads share the `PHOTO_UPLOAD` rate limit with the Reko route.

### Training photo pool

The training simulation (the Regie's «Reko-Meldung» step, `services/training_steps.file_reko_report`, and `…/simulate/rapport…`) attaches 0–2 scene photos to the simulated report, picked by incident type from a curated, CC-licensed pool shipped inside the backend: `backend/app/assets/training_photos/<type>/*.jpg` (attribution in `ATTRIBUTION.md` there, curated once with `scripts/download-training-photos.py`). They are copied through the same storage path as real uploads, so serving, deletion and cleanup behave the same, and no network is needed at runtime. A type without its own folder borrows a sibling's (`_POOL_ALIASES` in `backend/app/services/training_photos.py`); a stripped or missing pool just yields reports without photos.

## Security Considerations

### Access Control
- **Upload**: Requires valid form token (generated per incident)
- **Viewing**: **A session, or an event-scoped viewer token.** Of an archived Ereignis, among the sessions only an editor's or admin's. Archiving does not end a link at once: a viewer share token opens the photos until its own expiry, a Reko link until 48 hours after the archiving. `GET /api/photos/{incident}/{file}` writes an audit entry (`action_type="view_photo"`, with `changes.via = "session" | "viewer_token"`) and responds `Cache-Control: private, max-age=3600` (a viewer account and every link: `no-store`).
  A **viewer share token** (`/display/board?token=…`, 24 h, one event) also opens this route, but only for a photo that (a) belongs to an incident in that token's event AND (b) is listed by a **submitted** Reko report. Anything else answers `404`, never `403`, so a forwarded link cannot probe which photos exist. A Schadenplatz-Rapport photo sitting in the same directory on disk is NOT reachable this way, and neither are the photos of a draft Reko.
  **So Reko photos are not "never public": anybody holding a share link sees them.** Decide with that in mind who gets the link – see `_viewer_token_may_see_photo` in `backend/app/api/reko.py`.
- **Deletion**: Requires valid form token (same as upload)

### File Validation
- Extension check: Only `.jpg`, `.jpeg`, `.png`, `.webp` allowed
- Size limit: 10MB per file (configurable)
- Content validation: PIL opens and validates image data
- Safe filenames: Random UUIDs prevent directory traversal

### Performance
- **Compression**: Reduces storage and bandwidth usage
- **Caching**: photo responses are `private, max-age=3600` – cacheable by the operator's own browser, never by a shared cache. The in-app viewer asks with `?view=full`, answered `private, no-store`, so every open reaches the route and its `view_photo` entry (`changes.view = "full"`); a link-door answer (`token`, `reko_token`) is `no-store` too.
- **Cleanup**: Empty incident directories are automatically removed

## Troubleshooting

### Photos Not Persisting After Restart

**Symptom**: Photos disappear when Railway container restarts.

**Cause**: `PHOTOS_DIR` not set, or not pointing to volume mount.

**Solution**:
1. Verify volume is mounted at `/mnt/data` in Railway dashboard
2. Set `PHOTOS_DIR=/mnt/data/photos` environment variable
3. Redeploy the service
4. Check startup logs for "Photo storage directory: /mnt/data/photos"

### Permission Denied Errors

**Symptom**: Startup fails with "ERROR: Photos directory is not writable"

**Cause**: Volume mount has wrong permissions.

**Solution**:
1. Check Railway volume is properly attached
2. Verify mount path is exactly `/mnt/data`
3. Railway volumes should automatically have correct permissions
4. If issue persists, detach and re-attach the volume

### Photos Not Displaying

**Symptom**: Photo upload succeeds but serving returns 404.

**Cause**: Photo path mismatch between upload and serving.

**Solution**:
1. Check `PHOTOS_DIR` is consistent across all containers
2. Verify incident ID is correct (must be exact UUID)
3. Check filename was correctly returned from upload endpoint
4. Verify file exists: `ls /mnt/data/photos/{incident_id}/`

### Large Photo Files

**Symptom**: Upload fails with "File too large" error.

**Cause**: File exceeds 10MB limit (or custom `MAX_PHOTO_SIZE_MB`).

**Solution**:
1. Client should compress photos before upload (mobile apps should do this automatically)
2. Or increase `MAX_PHOTO_SIZE_MB` environment variable
3. Note: Backend automatically compresses/resizes after validation

## Monitoring

### Health Checks

Monitor startup logs for photo directory initialization:
```bash
# Railway CLI
railway logs --service backend | grep -i photo

# Expected output:
# Photo storage directory: /mnt/data/photos
# Photos directory ready: /mnt/data/photos
```

### Storage Usage

Check volume usage in Railway dashboard:
- Settings → Volumes → Usage

### Disk Space Calculation

Estimate storage needs:
```
Average compressed photo: ~200KB (after 1920px resize, JPEG quality 85)
Max photos per report: 20
Max size per report: ~4MB

100 reports with max photos: ~400MB
1000 reports: ~4GB
```

## Migration Notes

### Migrating from Ephemeral Storage

If you previously deployed without a volume:

1. **Photos are lost**: Ephemeral storage doesn't persist across deployments
2. **No migration needed**: Start fresh with volume-backed storage
3. **Update environment**: Set `PHOTOS_DIR=/mnt/data/photos`
4. **Redeploy**: Photos uploaded after this point will persist

### Backup Strategy

On the reference deployment (docker-compose) the photos live in the named `photos` volume, and
**they are not in the database**. A `pg_dump` alone therefore restores a board with missing
images. Back both up from the same moment.

**On compose this is already done for you** by the `backup` sidecar (`COMPOSE_PROFILES=backup`,
the `.env.example` default): `scripts/backup.sh --loop` takes a Postgres dump and a tarball of
the `photos` volume (mounted read-only) every night at `BACKUP_AT` (03:30), keeps
`BACKUP_KEEP_DAILY`/`BACKUP_KEEP_WEEKLY` (14/8) copies in `BACKUP_HOST_DIR` on the host, and turns
`unhealthy` in `docker compose ps` when the last backup failed or is stale. `just backup` takes one
now; `scripts/restore.sh <dump> --photos <tarball>` restores both into a fresh database
(DEPLOYMENT.md §6.1).

By hand, without the sidecar:

```bash
docker compose exec -T db pg_dump -U kprueck kprueck | gzip > kprueck-$(date +%F).sql.gz
docker run --rm -v kp-rueck_photos:/data -v "$PWD:/out" alpine \
  tar czf /out/photos-$(date +%F).tar.gz -C /data .
```

See [`DEPLOYMENT.md`](DEPLOYMENT.md) §6. On a managed PaaS the equivalent is whatever that
platform offers for volume export – but the rule is the same, and a persistent volume is not a
backup by itself: it only ensures uploads survive a normal container restart.

## Future Enhancements

- [ ] S3/CloudFlare R2 backend for better scalability
- [ ] WebP output format support (better compression)
- [ ] Thumbnail generation for faster preview loading
- [ ] Automatic cleanup of deleted incidents
- [ ] Photo rotation based on EXIF data
- [ ] Progressive image loading support

## Support

For issues related to photo storage:

1. Check Railway deployment logs
2. Verify volume is attached and accessible
3. Test with manual upload/download endpoints
4. Review this documentation
5. Check GitHub issues for similar problems
