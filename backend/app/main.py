import socket
socket.setdefaulttimeout(15.0) # Prevent Google API from hanging the threadpool

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.config import settings
from app.routers import sheets, config_router, dashboard, conversations
from app.session import require_session

app = FastAPI(title="CRM Dashboard API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if "*" in settings.cors_origins else settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# The API is open to the internet, and hiding the pages behind a login doesn't protect it.
signed_in = [Depends(require_session)]
app.include_router(sheets.router,        prefix="/api/sheets",        tags=["Sheets"],        dependencies=signed_in)
app.include_router(config_router.router, prefix="/api/config",        tags=["Config"],        dependencies=signed_in)
app.include_router(dashboard.router,     prefix="/api/dashboard",     tags=["Dashboard"],     dependencies=signed_in)
app.include_router(conversations.router, prefix="/api/conversations", tags=["Conversations"], dependencies=signed_in)
app.include_router(sheets.public_router,  prefix="/api/sheets",       tags=["Sheets"])
app.include_router(dashboard.cron_router, prefix="/api/dashboard",    tags=["Dashboard"])

import asyncio
import traceback
from datetime import datetime, timedelta
from app.services import db_service, email_service
from app.services.alert_service import check_and_send_alerts

@app.get("/health")
def health(): return {"status": "ok"}

def send_daily_email(name, send, today):
    """Send a daily email, unless it has already been sent today."""
    def sent_key(is_test_mode):
        # A test email only goes to the tester, so it mustn't stop the real one.
        return f"{name}{':test' if is_test_mode else ''}:{today.isoformat()}"

    try:
        already_sent = db_service.has_sent_reminder("system", sent_key(email_service.get_email_recipients()[2]))
    except Exception as e:
        print(f"[Scheduler] {name} not sent because checking whether it was already sent failed ({type(e).__name__})")
        return
    if already_sent:
        print(f"[Scheduler] {name} was already sent today")
        return

    result = send()
    if result["success"]:
        db_service.mark_reminder_sent("system", sent_key(result["is_test_mode"]))
    print(f"[Scheduler] {name} {'sent' if result['success'] else 'not sent'}")

async def run_daily_jobs(now: datetime, started: dict):
    """
    Run each daily job that's due. They're due once a day, at or after 10:00 AM. `now` is in IST, and
    `started` has the date each job last started in this server run.
    """
    if now.hour < 10:
        return
    today = now.date()
    jobs = {
        "daily_leads_digest": lambda: send_daily_email(
            "daily_leads_digest", email_service.dispatch_daily_leads_digest, today),
        "daily_proposals_alert": lambda: send_daily_email(
            "daily_proposals_alert", email_service.dispatch_proposals_followup_alert, today),
        "lead_reminders": check_and_send_alerts,
    }
    for name, job in jobs.items():
        if started.get(name) != today:
            # Saved before the job starts, because a slow or failed job would otherwise start again every minute.
            started[name] = today
            try:
                # Reading the sheet and sending email would stop the server responding if they ran on the event loop.
                await asyncio.to_thread(job)
            except Exception as e:
                # One failure mustn't stop the other jobs. The error's text could include lead details, so it isn't logged.
                print(f"[Scheduler] {name} failed ({type(e).__name__})")
                traceback.print_tb(e.__traceback__)

async def schedule_daily_tasks():
    """Background task: checks every minute whether any daily jobs need to run."""
    await asyncio.sleep(10)  # Let server boot fully
    print("Background daily scheduler started (polls every 60 seconds)...")

    started = {}
    while True:
        try:
            await run_daily_jobs(datetime.utcnow() + timedelta(hours=5, minutes=30), started)
        except Exception as e:
            print(f"[Scheduler error] {e}")

        await asyncio.sleep(60)

@app.on_event("startup")
async def startup_event():
    import anyio.to_thread
    # Increase threadpool to prevent exhaustion from concurrent Google Sheets API calls
    anyio.to_thread.current_default_thread_limiter().total_tokens = 200

    from app.services import config_service
    config_service.run_startup_migrations()

    import os
    run_scheduler = os.environ.get("RUN_BACKGROUND_SCHEDULER", "true").lower() == "true"
    if run_scheduler:
        print("Starting background daily task loop...")
        asyncio.create_task(schedule_daily_tasks())
    else:
        print("Background task loop disabled (Production HTTP Scheduler target mode active).")

@app.get("/debug-cors")
def debug_cors():
    import os
    return {
        "origins_in_settings": settings.cors_origins,
        "env_var": os.environ.get("CORS_ORIGINS")
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)

