echo '<a><b x="1">hi</b><b x="2">there</b></a>' > a.xml; test "$(xmllint --xpath 'string(//b[@x=2])' a.xml)" = there; xmllint --format a.xml | grep -c '<b ' | grep 2
