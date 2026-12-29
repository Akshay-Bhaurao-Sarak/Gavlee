# Gavlee verification results

Local verification on 24 December 2026 used isolated test data. The local workspace includes changes that have not been deployed.

| Check | Result | Scope |
|---|---|---|
| Browser checkout | Passed | Headless Chrome signed up a synthetic customer, confirmed the OTP, received 403 at the staff page, placed one order and checked the stock decrement from three units to two. |
| Account recovery | Passed locally | Logout redirected a profile request to login. Password reset and a new password plus OTP login succeeded. |
| Mail transport | Passed locally | Nodemailer authenticated via STARTTLS to a loopback SMTP receiver. The test mapped port 587 to 12587. All three emails stayed local. External inbox delivery remains untested. |
| Monitoring | Passed locally | Prometheus 3.17.0 scraped the protected endpoint. Grafana 13.4.1 loaded the dashboard and returned numeric results for all four queries. The 5xx panel reflected a deliberate database outage. |
| Database recovery | Passed locally | The app returned HTTP 503 when its disposable MongoDB stopped and HTTP 200 after restart. |
| Payment provider | Partial | Razorpay accepted the test credentials and returned sandbox order and payment data. The inspected order had no matching captured payment. No new payment was made. |
| Signed callbacks and account tests | Passed locally | 12 tests passed on standalone MongoDB using simulated provider responses. This does not establish external webhook delivery. |
| Container | Partial | A clean production-only npm install and a local production-mode app smoke test passed for home, readiness and health. Docker was unavailable so the Linux image has not been built or run here. |
| Railway | Passed on 25 December 2026 | After mapping MONGODB_URI to Railway’s existing MONGO_URI, /ready returned HTTP 200 with databaseConnected true in preview mode and /health returned HTTP 200 with status ok. The release used the navbar commit matching 59d7945. No production load test was run. |
| Local replica set | Passed on 25 December 2026 | 27 tests passed with none skipped. Node reported 92.64% line coverage. Five retries with the same key created one order across two servers. Ten sales succeeded, 90 attempts hit stock conflicts and both servers observed restocking. |

The CI workflow now requires at least 80% line coverage and checks both endpoints inside the built container in live authentication mode. The container check awaits a Docker-enabled runner.

The browser used the real application routes, local MongoDB and a test locality response. External browser assets were blocked. The test covered application behavior, not layout, live geocoding or online payment. All local monitoring services were temporary. See [engineering notes](engineering.md) for benchmark scope and reproduction commands.
