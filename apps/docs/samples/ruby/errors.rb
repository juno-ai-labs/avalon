require "rally"

rally = Rally::Client.new

begin
  rally.responses.create(model: "", input: "Hello")
rescue Rally::Error => e
  puts "#{e.status} #{e.code} #{e.param}" # 400 invalid_field model
end
