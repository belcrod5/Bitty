Pod::Spec.new do |s|
  s.name = 'BittyCallerDirectory'
  s.version = '1.0.0'
  s.summary = 'Manage a caller identification label on iOS'
  s.author = ''
  s.homepage = 'https://github.com/belcrod5/bitty'
  s.license = 'MIT'
  s.platforms = { :ios => '16.4' }
  s.source = { git: '' }
  s.static_framework = true
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.dependency 'BittyRunnerTLS'
  s.frameworks = 'CallKit', 'Contacts', 'UIKit'
  s.source_files = '**/*.swift'
end
