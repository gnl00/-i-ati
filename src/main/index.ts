import { app } from 'electron'
import { acquireDesktopProfile, failDesktopStartup, managedSlot } from './app/desktopProfile'
import { registerMainProtocolSchemes } from './app/protocols'

registerMainProtocolSchemes()

// Several services resolve profile paths when their modules load.
try {
  if (acquireDesktopProfile()) {
    void import('./app/MainApplication')
      .then(({ MainApplication }) => new MainApplication().registerLifecycle())
      .catch(failDesktopStartup)
  } else if (managedSlot) {
    failDesktopStartup(new Error('Another desktop instance owns this profile.'))
  } else {
    app.quit()
  }
} catch (error) {
  failDesktopStartup(error)
}
