// What a simulator goes without. An iPhone that has only just started runs 250 programs of iOS's own, and Murmur needs
// a few dozen: the others are Siri's, Health's, News's, and all of them see to themselves at once. That's more than
// fits in the 7 GB of GitHub's Macs, where starting a phone and opening an app then takes ten minutes, not one.
//
// By Apple's names for them, without the com.apple in front. One that isn't on a system is no trouble. Which of them
// can be missed was worked out by SimSlim (github.com/mobai-app/simslim, MIT licensed). Left on, though they're on
// its list, are the ones Murmur does use: to pick a photo, and to reach its watch.

const names = (list: string) => list.trim().split(/\s+/)

/** They draw what's around an app: the wallpaper, widgets and Live Activities. A script can have them (Script in device.ts). */
export const SCENERY = names('PosterBoard chronod liveactivitiesd linkd navd')

export const ASLEEP = [
  // Siri, and Apple Intelligence.
  ...names(`assistant_cdmd assistant_service siriactionsd siriinferenced siriknowledged sirittsd siri.context.service
    siri.acousticsignature corespeechd voiced voicebankingd speechmodeltrainingd intelligenceplatformd intelligencecontextd
    intelligenceflowd intelligencetasksd generativeexperiencesd knowledgeconstructiond naturallanguaged textunderstandingd
    modelcatalogd modelmanagerd mlhostd mlruntimed suggestd parsecd parsec-fbf proactiveeventtrackerd`),
  // Searching the phone.
  ...names('searchd searchtoold spotlightknowledged spotlightknowledged.updater corespotlightservice'),
  // An Apple account and iCloud, which it has none of.
  ...names(`appleaccountd appleaccounttransparencyd appleidsetupd akd cloudd cloudphotod ckdiscretionaryd cloudsettingssyncagent
    bird syncdefaultsd cdpd sosd SecureBackupDaemon TrustedPeersHelper protectedcloudstorage.protectedcloudkeysyncing
    icloudmailagent icloudsubscriptionoptimizerd communicationtrustd`),
  // The App Store, music and paying.
  ...names(`appstored appstorecomponentsd itunescloudd itunesstored storekitd amsaccountsd amsengagementd
    amsondevicestoraged videosubscriptionsd assetsubscriptiond musicd passd financed merchantd coreidvd`),
  // Mail, calendars, contacts and reminders.
  ...names('email.maild exchangesyncd dataaccess.dataaccessd calaccessd remindd contactsd contacts.postersyncd peopled'),
  // What Safari keeps, and links that open apps.
  ...names(`SafariBookmarksSyncAgent Safari.History Safari.passwordbreachd Safari.SafeBrowsing.Service safarifetcherd
    WebBookmarks.webbookmarksd webkit.adattributiond webkit.webpushd webprivacyd swcd`),
  // A family, and Screen Time.
  ...names(`familycircled FamilyControlsAgent familynotification askpermissiond asktod ScreenTimeAgent ScreenTimeSettingsAgent
    UsageTrackingAgent`),
  // Health, Fitness and Home.
  ...names(`healthd healthappd healthcontentd healtheventsd healthrecordsd finhealthd homed homeeventsd fitcore fitcore.session
    fitnesscoachingd fitnessintelligenced activityawardsd activitysharingd`),
  // What Photos works out about its pictures.
  ...names('photoanalysisd photosface mediaanalysisd mediaanalysisd.service mediastream.mstreamd medialibraryd assetsd.nebulad'),
  // News, Weather, Maps, Tips and games.
  ...names(`newsd weatherd Maps.mapssyncd Maps.mapspushd Maps.geocorrectiond maps.destinationd MapKit.SnapshotService
    jetpackassetd tipsd gamesaved GameController.gamecontrollerd`),
  // Messages and FaceTime.
  ...names(`imautomatichistorydeletionagent imcore.imtransferagent imdpersistence.IMDPersistenceAgent facetimemessagestored
    telephonyutilities.callservicesd`),
  // Cars, televisions, stickers and Find My.
  ...names('carkitd tvremoted avatarsd stickersd sociallayerd announced findmy.findmylocated'),
  // What Apple hears of it, and what a new phone asks for.
  ...names(`ap.adprivacyd ap.promotedcontentd diagnosticextensionsd feedbackd rtcreportingd securityuploadd geoanalyticsd triald
    followupd purplebuddy.budd devicecheckd`),
  // Notifications from Apple's servers. It can't reach them from GitHub's machines, and never stops trying.
  'apsd',
  // Being managed by a company, and the rest.
  ...names(`remotemanagementd RemoteManagementAgent managedassetsd businessservicesd deviceaccessd replicatord ind storagedatad
    StatusKitAgent countryd mobileassetd managedconfiguration.passcodenagd accessibility.axassetsd ClipServices.clipserviced`),
]
