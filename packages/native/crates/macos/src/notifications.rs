use std::ptr::{NonNull, null_mut};
use std::sync::Arc;

use block2::{DynBlock, RcBlock};
use napi_sys::{napi_callback_info, napi_env, napi_value};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{ClassType, define_class};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString, NSUUID};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNErrorCode, UNErrorDomain,
    UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions,
    UNNotificationRequest, UNNotificationSettings, UNNotificationSound, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};

use crate::app;
use crate::app_events::AppEvent;
use crate::bridge;
use crate::dispatch;
use crate::node_api::Result;
use crate::notification::Notification;

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "SunglintNotificationDelegate"]
    struct NotificationDelegate;

    unsafe impl NSObjectProtocol for NotificationDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn user_notification_center_will_present(
            &self,
            _: &UNUserNotificationCenter,
            notification: &UNNotification,
            complete: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let mut presentation =
                UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List;
            if notification.request().content().sound().is_some() {
                presentation |= UNNotificationPresentationOptions::Sound;
            }
            complete.call((presentation,));
        }
    }
);

pub(crate) struct NotificationCenter {
    center: Retained<UNUserNotificationCenter>,
    _delegate: Retained<NotificationDelegate>,
}

impl NotificationCenter {
    pub(crate) fn new() -> Result<Self> {
        let bundle = NSBundle::mainBundle();
        if bundle.bundleIdentifier().is_none()
            || !bundle
                .bundleURL()
                .pathExtension()
                .is_some_and(|extension| extension.to_string().eq_ignore_ascii_case("app"))
        {
            return Err("macOS notifications require a macOS application bundle. Use sunglint dev --macos or run the packaged app.".into());
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let delegate: Retained<NotificationDelegate> =
            unsafe { objc2::msg_send![NotificationDelegate::class(), new] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        Ok(Self {
            center,
            _delegate: delegate,
        })
    }

    fn request(&self, generation: u64, notification: Notification) {
        let notification = Arc::new(notification);
        let settings = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            let notification = notification.clone();
            app::on_app_session(generation, move |host| {
                if status == UNAuthorizationStatus::Denied {
                    send_result(notification.id, Ok(false));
                    return;
                }
                match host.notifications() {
                    Ok(center) if status == UNAuthorizationStatus::NotDetermined => {
                        center.authorize(generation, notification);
                    }
                    Ok(center) => center.submit(generation, &notification),
                    Err(error) => send_result(notification.id, Err(error.to_string())),
                }
            });
        });
        self.center
            .getNotificationSettingsWithCompletionHandler(&settings);
    }

    fn authorize(&self, generation: u64, notification: Arc<Notification>) {
        let permission = RcBlock::new(move |allowed: Bool, error: *mut NSError| {
            let result = system_result(allowed.as_bool(), error);
            let notification = notification.clone();
            app::on_app_session(generation, move |host| {
                if result != Ok(true) {
                    send_result(notification.id, result);
                    return;
                }
                match host.notifications() {
                    Ok(center) => center.submit(generation, &notification),
                    Err(error) => send_result(notification.id, Err(error.to_string())),
                }
            });
        });
        self.center
            .requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &permission,
            );
    }

    fn submit(&self, generation: u64, notification: &Notification) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&String::from_utf16_lossy(
            &notification.title,
        )));
        content.setBody(&NSString::from_str(&String::from_utf16_lossy(
            &notification.body,
        )));
        if !notification.silent {
            content.setSound(Some(&UNNotificationSound::defaultSound()));
        }
        let identifier = NSUUID::UUID().UUIDString();
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &identifier,
            &content,
            None,
        );
        let id = notification.id;
        let complete = RcBlock::new(move |error: *mut NSError| {
            let result = system_result(true, error);
            app::on_app_session(generation, move |_| send_result(id, result));
        });
        self.center
            .addNotificationRequest_withCompletionHandler(&request, Some(&complete));
    }
}

impl Drop for NotificationCenter {
    fn drop(&mut self) {
        self.center.setDelegate(None);
    }
}

fn system_result(accepted: bool, error: *mut NSError) -> std::result::Result<bool, String> {
    let Some(error) = (unsafe { error.as_ref() }) else {
        return Ok(accepted);
    };
    autoreleasepool(|_| {
        if error.code() == UNErrorCode::NotificationsNotAllowed.0
            && unsafe { UNErrorDomain }.is_some_and(|domain| domain == &*error.domain())
        {
            return Ok(false);
        }
        Err(error.localizedDescription().to_string())
    })
}

fn send_result(id: u32, result: std::result::Result<bool, String>) {
    bridge::send_app_event(AppEvent::NotificationResult(id, result));
}

pub(crate) unsafe extern "C" fn show_notification(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    dispatch::<4>(env, info, |call| {
        if !app::has_session() {
            return Err("Initialize the AppKit application before sending a notification.".into());
        }
        let notification = Notification::from_js(env, call.args)?;
        let generation = app::generation();
        app::on_app_session(generation, move |host| match host.notifications() {
            Ok(center) => center.request(generation, notification),
            Err(error) => send_result(notification.id, Err(error.to_string())),
        });
        Ok(null_mut())
    })
}
