Pod::Spec.new do |s|
  s.name           = 'RallyDeviceIntegrity'
  s.version        = '1.0.0'
  s.summary        = 'Apple device integrity proofs'
  s.description    = 'App Attest, DeviceCheck and StoreKit app transaction proofs for Rally device sign-in.'
  s.author         = 'Juno AI Labs'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'DeviceCheck', 'StoreKit'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
