# Agent Voice Asterisk

AI-powered voice calling system that integrates Asterisk, Redis/BullMQ, and OpenAI Realtime API to automate outbound calls with conversational AI.

## What It Does

- **Manages Calls**: Integrates with Asterisk PBX to originate and control phone calls
- **AI Conversations**: Uses OpenAI's Realtime API for natural voice interactions
- **Queue System**: Redis/BullMQ for scalable call processing
- **Recording**: Automatic call recording and transcription
- **RTP Handling**: Real-time audio streaming between Asterisk and OpenAI

## Architecture

The system consists of **2 main classes**:

1. **AsteriskRedisListener** - Main system that connects to Asterisk ARI and listens for jobs in Redis queue
2. **CallInitiator** - Simple interface to add call jobs to the queue

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Zadarma SIP Trunk

To make outbound calls, you need to configure your Zadarma credentials in the Asterisk configuration:

**File:** `conf/pjsip.conf`

Replace the following placeholders with your Zadarma account credentials:

- `YOUR_CODE_ZARDANA` → Your Zadarma SIP number (found in your Zadarma dashboard)
- `YOUR_PASSWORD_ZARDANA` → Your Zadarma SIP password (found in your Zadarma dashboard)

**Lines to update:**

- Line 19: Login comment
- Line 20: Password comment
- Line 34: `from_user=YOUR_CODE_ZARDANA`
- Line 50: `username=YOUR_CODE_ZARDANA`
- Line 51: `password=YOUR_PASSWORD_ZARDANA`
- Line 66: `client_uri=sip:YOUR_CODE_ZARDANA@sip.zadarma.com`
- Line 67: `contact_user=YOUR_CODE_ZARDANA`

**Example:**

```ini
# Before
username=YOUR_CODE_ZARDANA
password=YOUR_PASSWORD_ZARDANA

# After (with your credentials)
username=123456
password=mySecurePassword123
```

> **Where to find your credentials:** Login to [Zadarma Dashboard](https://my.zadarma.com) → SIP/PBX Settings → View your SIP credentials

### 3. Configure Environment

Copy the example environment file and fill in your values:

```bash
cp .env.example .env
```

Set the AMI secret in `conf/manager.conf` by replacing `YOUR_AMI_SECRET` with your Asterisk Manager password.

Example of the main variables:

```env
# Asterisk ARI
ARI_URL=http://asterisk:8088/ari
ARI_USERNAME=asterisk
ARI_PASSWORD=asterisk
ARI_APP=agent_voice_asterisk

# OpenAI
OPENAI_API_KEY=sk-your-key-here
REALTIME_MODEL=gpt-4o-realtime-preview-2024-12-17
OPENAI_VOICE=sage

# Redis
REDIS_HOST=redis
REDIS_PORT=6379

# RTP
RTP_PORT_START=10000
RTP_BIND_ADDR=0.0.0.0
RTP_EXTERNAL_HOST=auto

# System
LOG_LEVEL=info
CALL_DURATION_LIMIT_SECONDS=300

```

### 4. Start the System

```bash
npm start
```

The system will:

- Connect to Asterisk ARI
- Connect to Redis
- Start listening for call jobs

### 5. Initiate Calls

**Option A: Use the example script**

```bash
npm run example
```

**Option B: Programmatically**

```javascript
import CallInitiator from './src/CallInitiator.js';

const initiator = new CallInitiator();
await initiator.connect();

// Single call
await initiator.initiateCall({
  phoneNumber: '+5551999999999',
  leadId: 'lead-uuid',
  customPrompt: 'Your custom AI prompt...'
});

// Multiple calls
await initiator.initiateBulkCalls([
  { phoneNumber: '+5551999999999', leadId: 'lead-1' },
  { phoneNumber: '+5551888888888', leadId: 'lead-2' }
]);

await initiator.disconnect();
```

## Project Structure

```
src/
├── AsteriskRedisListener.js    # Main system (Asterisk + Redis integration)
├── CallInitiator.js             # Call initiator interface
├── services/
│   ├── ai/                      # AI service abstraction
│   ├── openai/                  # OpenAI integration
│   ├── recording/               # Call recording
│   └── rtp/                     # RTP protocol handling
├── config/                      # Configuration
└── utils/                       # State management

example-call.js                  # Complete usage example
```

## Call Flow

```
1. CallInitiator adds job to Redis queue
         ↓
2. AsteriskRedisListener picks up job
         ↓
3. System originates call via Asterisk
         ↓
4. RTP audio stream established
         ↓
5. OpenAI WebSocket connected
         ↓
6. AI conversation starts
         ↓
7. Call ends, resources cleaned up
```

## Requirements

- **Node.js**: >= 18.0.0
- **Asterisk**: With ARI enabled
- **Redis**: For job queue
- **OpenAI API Key**: With Realtime API access
- **Zadarma Account**: SIP trunk credentials for outbound calls

## Key Features

- ✅ Real-time voice conversations with AI
- ✅ Scalable call queue with Redis/BullMQ
- ✅ Automatic call recording and transcription
- ✅ Custom AI prompts per call
- ✅ Support for bulk call operations
- ✅ Graceful shutdown and resource cleanup
- ✅ Comprehensive logging

## Recording System

### Current Implementation

Currently, the system saves call recordings locally to the file system:

- **Audio files**: Saved in WAV format on the local disk
- **Transcriptions**: Stored in memory during the call
- **Location**: `/var/spool/asterisk/recording/` (configurable)

### Enterprise Features (Not Included)

The recording service (`src/services/recording/recordingService.js`) is designed to support enterprise features that have been removed from this open-source version:

**Database Integration:**

- Call metadata storage (duration, timestamps, participants)
- Full conversation transcriptions
- Call status and results tracking
- Activity logging and CRM integration
- Relationship tracking (accounts, leads, opportunities)

**Cloud Storage (S3):**

- Automatic upload of recordings to AWS S3 or compatible storage
- Audio format conversion (WAV to MP3)
- Secure URL generation for playback
- Automatic local file cleanup after upload

**To Implement These Features:**

1. **Add Database Models**: Create models for `CallRecording`, `CallTranscription`, and `Activity`
2. **Configure S3**: Implement `uploadBufferToStorage()` function with your S3 credentials
3. **Uncomment Code**: The recording service has placeholder functions ready to integrate with your database
4. **Update Imports**: Add database and S3 service imports back to `recordingService.js`

Example database schema fields:

```javascript
CallRecording: {
  channelId, sessionUuid, phoneNumber,
  audioFilePath, s3AudioUrl, 
  startTime, endTime, durationMs,
  transcriptionFull, status,
  accountId, customerId, leadId, userId
}
```

> **Note**: These enterprise features were removed to keep the open-source version simple and dependency-free. You can implement them according to your specific infrastructure and requirements.

## Troubleshooting

### Zadarma Connection Issues

If you're having trouble making outbound calls:

1. **Verify credentials**: Make sure you replaced ALL instances of `YOUR_CODE_ZARDANA` and `YOUR_PASSWORD_ZARDANA` in `conf/pjsip.conf`
2. **Check Zadarma account**: Ensure your Zadarma account is active and has sufficient balance
3. **Test SIP registration**: Look for `zadarma_reg` registration success in Asterisk logs
4. **Firewall**: Ensure UDP port 5060 is open for SIP signaling

## License

MIT

## Author

Pedro Camargo
